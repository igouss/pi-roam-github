import { createSign } from "node:crypto";
import { type Ctx, invalid, type PiRoamPrincipal, PluginError } from "@earendil-works/pi-roam/v1";
import { SecretStoreThing } from "igouss-secrets/contract";
import { SecretStore } from "igouss-secrets/contract.server";
import {
  type GitHubApiAuthStatus,
  GitHubAppIdSecret,
  GitHubAppSlugSecret,
  type GitHubCheckSummary,
  type GitHubCommitChecks,
  type GitHubCommitStatusResult,
  type GitHubCommitStatusState,
  type GitHubCreatedComment,
  type GitHubFileContent,
  GitHubInstallationIdSecret,
  GitHubPrivateKeySecret,
  type GitHubPullRequest,
  type GitHubPullRequestComment,
  type GitHubPullRequestDiff,
  type GitHubPullRequestFile,
  type GitHubReviewInlineComment,
  type GitHubSubmittedReview,
  GitHubTokenSecret,
} from "./contract.ts";
import { githubPlugin } from "./plugin.ts";

const GITHUB_API_BASE = "https://api.github.com";
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;

export type FetchLike = typeof fetch;

interface CachedToken {
  readonly cacheKey: string;
  readonly token: string;
  readonly expiresAtMs: number;
}

interface RawAppCreds {
  readonly appId: string;
  readonly appSlug: string | null;
  readonly installationId: string;
  readonly privateKey: string;
}

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Signs a short-lived RS256 GitHub App JWT (`iss = appId`, 5m lifetime). */
export function signGitHubAppJwt(appId: string, privateKeyPem: string, nowSec?: number): string {
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = toBase64Url(JSON.stringify({ iat: now - 60, exp: now + 300, iss: appId }));
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKeyPem);
  return `${signingInput}.${toBase64Url(signature)}`;
}

function assertValidRepo(repo: string): [string, string] {
  if (!REPO_RE.test(repo)) {
    throw invalid("args", `igouss.github: invalid repository name "${repo}" (expected owner/repo)`);
  }
  const [owner, name] = repo.split("/");
  return [owner ?? "", name ?? ""];
}

function encodeRepoPath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function strOf(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function intOf(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function boolOf(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function objOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizePullRequest(raw: unknown): GitHubPullRequest {
  const pr = objOf(raw);
  const head = objOf(pr.head);
  const base = objOf(pr.base);
  const user = objOf(pr.user);
  const rawLabels = Array.isArray(pr.labels) ? pr.labels : [];
  return {
    id: intOf(pr.id),
    number: Math.max(1, intOf(pr.number, 1)),
    title: strOf(pr.title),
    body: strOf(pr.body),
    state: pr.state === "closed" ? "closed" : "open",
    draft: boolOf(pr.draft),
    merged: boolOf(pr.merged),
    htmlUrl: strOf(pr.html_url),
    authorLogin: strOf(user.login),
    head: { ref: strOf(head.ref), sha: strOf(head.sha), label: strOf(head.label) },
    base: { ref: strOf(base.ref), sha: strOf(base.sha), label: strOf(base.label) },
    labels: rawLabels.map((item) => {
      const label = objOf(item);
      return { name: strOf(label.name), color: strOf(label.color) };
    }),
  };
}

function normalizePrFile(raw: unknown): GitHubPullRequestFile {
  const file = objOf(raw);
  return {
    filename: strOf(file.filename),
    status: strOf(file.status),
    additions: Math.max(0, intOf(file.additions)),
    deletions: Math.max(0, intOf(file.deletions)),
    changes: Math.max(0, intOf(file.changes)),
    patch: typeof file.patch === "string" ? file.patch : null,
  };
}

function normalizeComment(raw: unknown, kind: "issue" | "review"): GitHubPullRequestComment {
  const c = objOf(raw);
  const user = objOf(c.user);
  const rawLine = typeof c.line === "number" ? c.line : c.original_line;
  return {
    id: intOf(c.id),
    kind,
    authorLogin: strOf(user.login),
    body: strOf(c.body),
    path: typeof c.path === "string" ? c.path : null,
    line: typeof rawLine === "number" && Number.isFinite(rawLine) ? Math.trunc(rawLine) : null,
    createdAt: strOf(c.created_at),
    htmlUrl: strOf(c.html_url),
  };
}

export interface SecretLookup<TContext = Ctx<PiRoamPrincipal>> {
  read(namespace: "system" | "pi-roam", key: string, ctx: TContext): Promise<string | null>;
}

/** Creates a `SecretLookup` backed by `igouss.secrets` (fails closed when uninstalled). */
export function createStoreSecretLookup(hasSecretsPlugin: () => boolean): SecretLookup {
  return {
    async read(namespace, key, ctx) {
      if (!hasSecretsPlugin()) {
        return null;
      }
      try {
        const store = await ctx.get(SecretStore, {});
        const val = await store.get({ namespace, key }, ctx);
        return val !== null && val.length > 0 ? val : null;
      } catch {
        return null;
      }
    },
  };
}

export { SecretStoreThing };

/** Server-only GitHub REST API client supporting GitHub App installation tokens and fallback PATs. */
export class GitHubApiClient<TContext = Ctx<PiRoamPrincipal>> {
  readonly #secrets: SecretLookup<TContext>;
  readonly #fetch: FetchLike;
  readonly #apiBase: string;
  #cached: CachedToken | null = null;

  constructor(options: {
    readonly secrets: SecretLookup<TContext>;
    readonly fetchFn?: FetchLike;
    readonly apiBase?: string;
  }) {
    this.#secrets = options.secrets;
    this.#fetch = options.fetchFn ?? fetch;
    this.#apiBase = options.apiBase ?? GITHUB_API_BASE;
  }

  async #readAppCreds(ctx: TContext): Promise<RawAppCreds | null> {
    const [appId, appSlug, installationId, privateKey] = await Promise.all([
      this.#secrets.read(GitHubAppIdSecret.namespace, GitHubAppIdSecret.key, ctx),
      this.#secrets.read(GitHubAppSlugSecret.namespace, GitHubAppSlugSecret.key, ctx),
      this.#secrets.read(GitHubInstallationIdSecret.namespace, GitHubInstallationIdSecret.key, ctx),
      this.#secrets.read(GitHubPrivateKeySecret.namespace, GitHubPrivateKeySecret.key, ctx),
    ]);
    if (appId !== null && installationId !== null && privateKey !== null) {
      return { appId, appSlug, installationId, privateKey };
    }
    return null;
  }

  async #readFallbackToken(ctx: TContext): Promise<string | null> {
    const sys = await this.#secrets.read("system", GitHubTokenSecret.key, ctx);
    if (sys !== null) {
      return sys;
    }
    return this.#secrets.read("pi-roam", GitHubTokenSecret.key, ctx);
  }

  async authStatus(ctx: TContext): Promise<GitHubApiAuthStatus> {
    const app = await this.#readAppCreds(ctx);
    if (app !== null) {
      return { configured: true, mode: "app", appSlug: app.appSlug };
    }
    const token = await this.#readFallbackToken(ctx);
    if (token !== null) {
      return { configured: true, mode: "token", appSlug: null };
    }
    return { configured: false, mode: "none", appSlug: null };
  }

  async #mintInstallationToken(
    creds: RawAppCreds,
    forceRefresh = false,
  ): Promise<{ readonly token: string; readonly fromCache: boolean }> {
    const cacheKey = `${creds.appId}:${creds.installationId}`;
    const now = Date.now();
    if (
      !forceRefresh &&
      this.#cached !== null &&
      this.#cached.cacheKey === cacheKey &&
      this.#cached.expiresAtMs - TOKEN_REFRESH_SKEW_MS > now
    ) {
      return { token: this.#cached.token, fromCache: true };
    }
    const jwt = signGitHubAppJwt(creds.appId, creds.privateKey);
    const url = `${this.#apiBase}/app/installations/${encodeURIComponent(creds.installationId)}/access_tokens`;
    const resp = await this.#fetch(url, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${jwt}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "igouss-github-pi-roam/0.6.1",
      },
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new PluginError(
        githubPlugin.id("github-app-token-failed"),
        `Failed to mint GitHub App installation token (HTTP ${String(resp.status)}): ${detail.slice(0, 300)}`,
      );
    }
    const body = objOf((await resp.json()) as unknown);
    const token = strOf(body.token);
    if (token.length === 0) {
      throw new PluginError(
        githubPlugin.id("github-app-token-failed"),
        "GitHub App installation token response did not include a token",
      );
    }
    const parsedExpiry = Date.parse(strOf(body.expires_at));
    const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : now + 50 * 60 * 1000;
    this.#cached = { cacheKey, token, expiresAtMs };
    return { token, fromCache: false };
  }

  async #resolveBearerToken(
    ctx: TContext,
    forceRefresh = false,
  ): Promise<{ readonly token: string; readonly fromCache: boolean }> {
    const app = await this.#readAppCreds(ctx);
    if (app !== null) {
      return this.#mintInstallationToken(app, forceRefresh);
    }
    const token = await this.#readFallbackToken(ctx);
    if (token !== null) {
      return { token, fromCache: false };
    }
    throw new PluginError(
      githubPlugin.id("github-not-configured"),
      "GitHub API credentials are not configured in igouss.secrets (expected system:github/app-id + installation-id + private-key, or github/token)",
    );
  }

  async #fetchRaw(
    method: "GET" | "POST",
    path: string,
    ctx: TContext,
    options: { readonly accept?: string; readonly body?: Record<string, unknown> } = {},
  ): Promise<Response> {
    const send = (token: string) => {
      const headers: Record<string, string> = {
        accept: options.accept ?? "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "igouss-github-pi-roam/0.6.1",
      };
      if (options.body !== undefined) {
        headers["content-type"] = "application/json";
      }
      return this.#fetch(`${this.#apiBase}${path}`, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    };

    const resolved = await this.#resolveBearerToken(ctx);
    const resp = await send(resolved.token);
    if ((resp.status === 401 || resp.status === 403) && resolved.fromCache) {
      await resp.body?.cancel().catch(() => undefined);
      this.#cached = null;
      const refreshed = await this.#resolveBearerToken(ctx, true);
      return send(refreshed.token);
    }
    return resp;
  }

  async #requestJson(
    method: "GET" | "POST",
    path: string,
    ctx: TContext,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const resp = await this.#fetchRaw(method, path, ctx, body === undefined ? {} : { body });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new PluginError(
        githubPlugin.id("github-api-error"),
        `GitHub API ${method} ${path} failed (HTTP ${String(resp.status)}): ${detail.slice(0, 400)}`,
      );
    }
    return resp.json();
  }

  async listAccessibleRepos(ctx: TContext, limit = 50): Promise<string[]> {
    const capped = Math.max(1, Math.min(100, Math.trunc(limit)));
    const app = await this.#readAppCreds(ctx);
    if (app !== null) {
      const all: { fullName: string; pushedAt: number; hasOpen: boolean }[] = [];
      for (let page = 1; page <= 5; page += 1) {
        const raw = objOf(
          await this.#requestJson(
            "GET",
            `/installation/repositories?per_page=100&page=${String(page)}`,
            ctx,
          ),
        );
        const batch = Array.isArray(raw.repositories) ? raw.repositories : [];
        for (const item of batch) {
          const r = objOf(item);
          const fullName = strOf(r.full_name);
          if (!REPO_RE.test(fullName)) continue;
          const pushedAt = Date.parse(strOf(r.pushed_at)) || Date.parse(strOf(r.updated_at)) || 0;
          const hasOpen = intOf(r.open_issues_count) > 0;
          all.push({ fullName, pushedAt, hasOpen });
        }
        if (batch.length < 100) {
          break;
        }
      }
      // Sort most recently pushed first; always include repos that currently have open issues/PRs.
      all.sort((a, b) => b.pushedAt - a.pushedAt);
      const selected: string[] = [];
      const seen = new Set<string>();
      for (const r of all) {
        if (r.hasOpen && !seen.has(r.fullName)) {
          seen.add(r.fullName);
          selected.push(r.fullName);
        }
      }
      for (const r of all) {
        if (selected.length >= capped) break;
        if (!seen.has(r.fullName)) {
          seen.add(r.fullName);
          selected.push(r.fullName);
        }
      }
      return selected.slice(0, capped);
    }
    const raw = await this.#requestJson(
      "GET",
      `/user/repos?sort=pushed&direction=desc&per_page=${String(capped)}`,
      ctx,
    );
    const repos = Array.isArray(raw) ? raw : [];
    return repos
      .map((r) => strOf(objOf(r).full_name))
      .filter((fullName) => REPO_RE.test(fullName));
  }

  async listRepositoryPullRequests(
    repo: string,
    ctx: TContext,
    options: { readonly state?: "open" | "closed" | "all"; readonly limit?: number } = {},
  ): Promise<GitHubPullRequest[]> {
    const [owner, name] = assertValidRepo(repo);
    const state = options.state ?? "all";
    const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 20)));
    const raw = await this.#requestJson(
      "GET",
      `/repos/${owner}/${name}/pulls?state=${state}&sort=updated&direction=desc&per_page=${String(limit)}`,
      ctx,
    );
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((item) => {
      const pr = objOf(item);
      const normalized = normalizePullRequest(pr);
      const merged = normalized.merged || typeof pr.merged_at === "string";
      return merged === normalized.merged ? normalized : { ...normalized, merged };
    });
  }

  async getCommitChecks(repo: string, sha: string, ctx: TContext): Promise<GitHubCommitChecks> {
    const [owner, name] = assertValidRepo(repo);
    const encodedSha = encodeURIComponent(sha);

    const [statusResp, checksResp] = await Promise.all([
      this.#fetchRaw("GET", `/repos/${owner}/${name}/commits/${encodedSha}/status`, ctx),
      this.#fetchRaw("GET", `/repos/${owner}/${name}/commits/${encodedSha}/check-runs`, ctx),
    ]);

    const checks: GitHubCheckSummary[] = [];

    if (statusResp.ok) {
      const raw = objOf((await statusResp.json()) as unknown);
      const statuses = Array.isArray(raw.statuses) ? raw.statuses : [];
      for (const item of statuses) {
        const s = objOf(item);
        const stateStr = strOf(s.state);
        const status: GitHubCheckSummary["status"] =
          stateStr === "success"
            ? "success"
            : stateStr === "pending"
              ? "pending"
              : stateStr === "failure" || stateStr === "error"
                ? "failure"
                : "neutral";
        checks.push({
          name: strOf(s.context, "status"),
          status,
          description: strOf(s.description),
          targetUrl: typeof s.target_url === "string" && s.target_url.length > 0 ? s.target_url : null,
        });
      }
    }

    if (checksResp.ok) {
      const raw = objOf((await checksResp.json()) as unknown);
      const runs = Array.isArray(raw.check_runs) ? raw.check_runs : [];
      for (const item of runs) {
        const r = objOf(item);
        const runStatus = strOf(r.status);
        const conclusion = strOf(r.conclusion);
        let status: GitHubCheckSummary["status"] = "pending";
        if (runStatus === "completed") {
          if (conclusion === "success") {
            status = "success";
          } else if (
            conclusion === "failure" ||
            conclusion === "timed_out" ||
            conclusion === "action_required" ||
            conclusion === "cancelled"
          ) {
            status = "failure";
          } else {
            status = "neutral";
          }
        }
        checks.push({
          name: strOf(r.name, "check"),
          status,
          description: conclusion || runStatus || "pending",
          targetUrl: typeof r.html_url === "string" && r.html_url.length > 0 ? r.html_url : null,
        });
      }
    }

    let ciState: GitHubCommitChecks["ciState"] = "unknown";
    if (checks.length > 0) {
      if (checks.some((c) => c.status === "failure")) {
        ciState = "failure";
      } else if (checks.some((c) => c.status === "pending")) {
        ciState = "pending";
      } else if (checks.some((c) => c.status === "success")) {
        ciState = "success";
      } else {
        ciState = "unknown";
      }
    }

    return { ciState, checks };
  }

  async getFileContent(
    repo: string,
    ref: string,
    path: string,
    ctx: TContext,
  ): Promise<GitHubFileContent | null> {
    const [owner, name] = assertValidRepo(repo);
    const encodedPath = encodeRepoPath(path);
    const apiPath = `/repos/${owner}/${name}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`;
    const resp = await this.#fetchRaw("GET", apiPath, ctx);
    if (resp.status === 404) {
      return null;
    }
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new PluginError(
        githubPlugin.id("github-api-error"),
        `GitHub API GET ${apiPath} failed (HTTP ${String(resp.status)}): ${detail.slice(0, 400)}`,
      );
    }
    const raw = objOf((await resp.json()) as unknown);
    if (raw.type !== "file" || typeof raw.content !== "string") {
      return null;
    }
    const content =
      raw.encoding === "base64"
        ? Buffer.from(raw.content.replace(/\n/g, ""), "base64").toString("utf8")
        : raw.content;
    return {
      path: strOf(raw.path, path),
      sha: strOf(raw.sha),
      content,
    };
  }

  async getPullRequestDiff(
    repo: string,
    pullNumber: number,
    ctx: TContext,
    maxChars = 120_000,
  ): Promise<GitHubPullRequestDiff> {
    const [owner, name] = assertValidRepo(repo);
    const apiPath = `/repos/${owner}/${name}/pulls/${String(pullNumber)}`;
    const resp = await this.#fetchRaw("GET", apiPath, ctx, {
      accept: "application/vnd.github.v3.diff",
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new PluginError(
        githubPlugin.id("github-api-error"),
        `GitHub API GET ${apiPath} (diff) failed (HTTP ${String(resp.status)}): ${detail.slice(0, 400)}`,
      );
    }
    const raw = await resp.text();
    if (raw.length <= maxChars) {
      return { diff: raw, truncated: false };
    }
    const notice = `\n\n... [diff truncated at ${String(maxChars)} of ${String(raw.length)} characters] ...\n`;
    return {
      diff: raw.slice(0, Math.max(0, maxChars - notice.length)) + notice,
      truncated: true,
    };
  }

  async setCommitStatus(
    input: {
      readonly repo: string;
      readonly sha: string;
      readonly state: GitHubCommitStatusState;
      readonly context: string;
      readonly description: string;
      readonly targetUrl?: string;
    },
    ctx: TContext,
  ): Promise<GitHubCommitStatusResult> {
    const [owner, name] = assertValidRepo(input.repo);
    const payload: Record<string, unknown> = {
      state: input.state,
      context: input.context.slice(0, 128),
      description: input.description.slice(0, 140),
    };
    if (input.targetUrl !== undefined && input.targetUrl.length > 0) {
      payload.target_url = input.targetUrl;
    }
    const raw = objOf(
      await this.#requestJson(
        "POST",
        `/repos/${owner}/${name}/statuses/${encodeURIComponent(input.sha)}`,
        ctx,
        payload,
      ),
    );
    const rawState = strOf(raw.state, input.state);
    const state: GitHubCommitStatusState =
      rawState === "pending" ||
      rawState === "success" ||
      rawState === "failure" ||
      rawState === "error"
        ? rawState
        : input.state;
    return {
      id: intOf(raw.id),
      state,
      context: strOf(raw.context, input.context),
      description: strOf(raw.description, input.description),
      targetUrl: typeof raw.target_url === "string" ? raw.target_url : null,
    };
  }

  async getPullRequest(
    repo: string,
    pullNumber: number,
    ctx: TContext,
  ): Promise<GitHubPullRequest> {
    const [owner, name] = assertValidRepo(repo);
    const raw = await this.#requestJson(
      "GET",
      `/repos/${owner}/${name}/pulls/${String(pullNumber)}`,
      ctx,
    );
    return normalizePullRequest(raw);
  }

  async listPullRequestFiles(
    repo: string,
    pullNumber: number,
    ctx: TContext,
  ): Promise<GitHubPullRequestFile[]> {
    const [owner, name] = assertValidRepo(repo);
    const raw = await this.#requestJson(
      "GET",
      `/repos/${owner}/${name}/pulls/${String(pullNumber)}/files?per_page=100`,
      ctx,
    );
    return Array.isArray(raw) ? raw.map(normalizePrFile) : [];
  }

  async listPullRequestComments(
    repo: string,
    pullNumber: number,
    ctx: TContext,
  ): Promise<GitHubPullRequestComment[]> {
    const [owner, name] = assertValidRepo(repo);
    const [issueRaw, reviewRaw] = await Promise.all([
      this.#requestJson(
        "GET",
        `/repos/${owner}/${name}/issues/${String(pullNumber)}/comments?per_page=100`,
        ctx,
      ),
      this.#requestJson(
        "GET",
        `/repos/${owner}/${name}/pulls/${String(pullNumber)}/comments?per_page=100`,
        ctx,
      ),
    ]);
    const issueComments = Array.isArray(issueRaw)
      ? issueRaw.map((item) => normalizeComment(item, "issue"))
      : [];
    const reviewComments = Array.isArray(reviewRaw)
      ? reviewRaw.map((item) => normalizeComment(item, "review"))
      : [];
    return [...issueComments, ...reviewComments].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
  }

  async commentOnPullRequest(
    repo: string,
    pullNumber: number,
    body: string,
    ctx: TContext,
  ): Promise<GitHubCreatedComment> {
    const [owner, name] = assertValidRepo(repo);
    const raw = objOf(
      await this.#requestJson(
        "POST",
        `/repos/${owner}/${name}/issues/${String(pullNumber)}/comments`,
        ctx,
        { body },
      ),
    );
    return {
      id: intOf(raw.id),
      htmlUrl: strOf(raw.html_url),
      authorLogin: strOf(objOf(raw.user).login),
    };
  }

  async submitPullRequestReview(
    input: {
      readonly repo: string;
      readonly pullNumber: number;
      readonly event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
      readonly body?: string;
      readonly commitId?: string;
      readonly comments?: readonly GitHubReviewInlineComment[];
      readonly fallbackToCommentOn422?: boolean;
    },
    ctx: TContext,
  ): Promise<GitHubSubmittedReview> {
    const [owner, name] = assertValidRepo(input.repo);
    const apiPath = `/repos/${owner}/${name}/pulls/${String(input.pullNumber)}/reviews`;
    const buildPayload = (event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES") => {
      const payload: Record<string, unknown> = { event };
      if (input.body !== undefined) {
        payload.body = input.body;
      }
      if (input.commitId !== undefined && input.commitId.length > 0) {
        payload.commit_id = input.commitId;
      }
      if (input.comments !== undefined && input.comments.length > 0) {
        payload.comments = input.comments.map((c) => ({
          path: c.path,
          line: c.line,
          side: c.side ?? "RIGHT",
          body: c.body,
        }));
      }
      return payload;
    };

    let resp = await this.#fetchRaw("POST", apiPath, ctx, { body: buildPayload(input.event) });
    if (resp.status === 422 && input.fallbackToCommentOn422 === true && input.event !== "COMMENT") {
      resp = await this.#fetchRaw("POST", apiPath, ctx, { body: buildPayload("COMMENT") });
    }
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new PluginError(
        githubPlugin.id("github-api-error"),
        `GitHub API POST ${apiPath} failed (HTTP ${String(resp.status)}): ${detail.slice(0, 400)}`,
      );
    }
    const raw = objOf((await resp.json()) as unknown);
    return {
      id: intOf(raw.id),
      state: strOf(raw.state),
      htmlUrl: strOf(raw.html_url),
      authorLogin: strOf(objOf(raw.user).login),
    };
  }
}
