import { createSign } from "node:crypto";
import { type Ctx, invalid, type PiRoamPrincipal, PluginError } from "@earendil-works/pi-roam/v1";
import { SecretStoreThing } from "igouss-secrets/contract";
import { SecretStore } from "igouss-secrets/contract.server";
import {
  type GitHubApiAuthStatus,
  GitHubAppIdSecret,
  GitHubAppSlugSecret,
  type GitHubCreatedComment,
  GitHubInstallationIdSecret,
  GitHubPrivateKeySecret,
  type GitHubPullRequest,
  type GitHubPullRequestComment,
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

  async #mintInstallationToken(creds: RawAppCreds): Promise<string> {
    const cacheKey = `${creds.appId}:${creds.installationId}`;
    const now = Date.now();
    if (
      this.#cached !== null &&
      this.#cached.cacheKey === cacheKey &&
      this.#cached.expiresAtMs - TOKEN_REFRESH_SKEW_MS > now
    ) {
      return this.#cached.token;
    }
    const jwt = signGitHubAppJwt(creds.appId, creds.privateKey);
    const url = `${this.#apiBase}/app/installations/${encodeURIComponent(creds.installationId)}/access_tokens`;
    const resp = await this.#fetch(url, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${jwt}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "igouss-github-pi-roam/0.3.0",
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
    return token;
  }

  async #resolveBearerToken(ctx: TContext): Promise<string> {
    const app = await this.#readAppCreds(ctx);
    if (app !== null) {
      return this.#mintInstallationToken(app);
    }
    const token = await this.#readFallbackToken(ctx);
    if (token !== null) {
      return token;
    }
    throw new PluginError(
      githubPlugin.id("github-not-configured"),
      "GitHub API credentials are not configured in igouss.secrets (expected system:github/app-id + installation-id + private-key, or github/token)",
    );
  }

  async #requestJson(
    method: "GET" | "POST",
    path: string,
    ctx: TContext,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const token = await this.#resolveBearerToken(ctx);
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "igouss-github-pi-roam/0.3.0",
    };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const resp = await this.#fetch(`${this.#apiBase}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new PluginError(
        githubPlugin.id("github-api-error"),
        `GitHub API ${method} ${path} failed (HTTP ${String(resp.status)}): ${detail.slice(0, 400)}`,
      );
    }
    return resp.json();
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
    },
    ctx: TContext,
  ): Promise<GitHubSubmittedReview> {
    const [owner, name] = assertValidRepo(input.repo);
    const payload: Record<string, unknown> = { event: input.event };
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
    const raw = objOf(
      await this.#requestJson(
        "POST",
        `/repos/${owner}/${name}/pulls/${String(input.pullNumber)}/reviews`,
        ctx,
        payload,
      ),
    );
    return {
      id: intOf(raw.id),
      state: strOf(raw.state),
      htmlUrl: strOf(raw.html_url),
      authorLogin: strOf(objOf(raw.user).login),
    };
  }
}
