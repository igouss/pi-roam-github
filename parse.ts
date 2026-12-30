import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { type ParseWebhookResult, parsedWebhookEvent } from "igouss-webhooks/contract.server";
import {
  type GitHubBranchRef,
  GitHubCheckRunEvent,
  type GitHubCommitSummary,
  type GitHubIssue,
  GitHubIssueCommentEvent,
  GitHubIssuesEvent,
  type GitHubLabel,
  GitHubOtherEvent,
  type GitHubPullRequest,
  GitHubPullRequestEvent,
  GitHubPullRequestReviewEvent,
  GitHubPushEvent,
  GitHubReleaseEvent,
  type GitHubRepository,
  type GitHubUser,
  GitHubWorkflowRunEvent,
} from "./contract.ts";

type WireRecord = Record<string, unknown>;

function asRecord(value: unknown): WireRecord | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as WireRecord;
  }
  return null;
}

function asStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asInt(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isInteger(value) ? value : fallback;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseUser(raw: unknown): GitHubUser | null {
  const rec = asRecord(raw);
  if (rec === null) {
    return null;
  }
  const login = asStr(rec.login);
  if (login.length === 0) {
    return null;
  }
  return {
    id: asInt(rec.id),
    login,
    htmlUrl: asStr(rec.html_url),
  };
}

function parseRepository(raw: unknown): GitHubRepository | null {
  const rec = asRecord(raw);
  if (rec === null) {
    return null;
  }
  const fullName = asStr(rec.full_name);
  if (fullName.length === 0) {
    return null;
  }
  const ownerRec = asRecord(rec.owner);
  return {
    id: asInt(rec.id),
    name: asStr(rec.name, fullName.split("/")[1] ?? fullName),
    fullName,
    isPrivate: asBool(rec.private),
    defaultBranch: asStr(rec.default_branch, "main"),
    htmlUrl: asStr(rec.html_url),
    ownerLogin: asStr(ownerRec?.login, fullName.split("/")[0] ?? ""),
  };
}

function parseLabels(raw: unknown): GitHubLabel[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: GitHubLabel[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (rec !== null && typeof rec.name === "string") {
      out.push({ name: rec.name, color: asStr(rec.color) });
    }
  }
  return out;
}

function parseBranchRef(raw: unknown): GitHubBranchRef {
  const rec = asRecord(raw);
  return {
    ref: asStr(rec?.ref),
    sha: asStr(rec?.sha),
    label: asStr(rec?.label),
  };
}

function parseCommit(raw: unknown): GitHubCommitSummary | null {
  const rec = asRecord(raw);
  if (rec === null) {
    return null;
  }
  const id = asStr(rec.id);
  if (id.length === 0) {
    return null;
  }
  const authorRec = asRecord(rec.author);
  return {
    id,
    message: asStr(rec.message),
    url: asStr(rec.url),
    authorName: asStr(authorRec?.name),
    timestamp: asStr(rec.timestamp),
  };
}

function parseCommits(raw: unknown): GitHubCommitSummary[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const commits: GitHubCommitSummary[] = [];
  for (const item of raw) {
    const parsed = parseCommit(item);
    if (parsed !== null) {
      commits.push(parsed);
    }
  }
  return commits;
}

function parsePullRequest(raw: unknown): GitHubPullRequest | null {
  const rec = asRecord(raw);
  if (rec === null) {
    return null;
  }
  const number = asInt(rec.number);
  if (number < 1) {
    return null;
  }
  const userRec = asRecord(rec.user);
  return {
    id: asInt(rec.id),
    number,
    title: asStr(rec.title),
    body: asStr(rec.body),
    state: rec.state === "closed" ? "closed" : "open",
    draft: asBool(rec.draft),
    merged: asBool(rec.merged),
    htmlUrl: asStr(rec.html_url),
    authorLogin: asStr(userRec?.login),
    head: parseBranchRef(rec.head),
    base: parseBranchRef(rec.base),
    labels: parseLabels(rec.labels),
  };
}

function parseIssue(raw: unknown): GitHubIssue | null {
  const rec = asRecord(raw);
  if (rec === null) {
    return null;
  }
  const number = asInt(rec.number);
  if (number < 1) {
    return null;
  }
  const userRec = asRecord(rec.user);
  return {
    id: asInt(rec.id),
    number,
    title: asStr(rec.title),
    body: asStr(rec.body),
    state: rec.state === "closed" ? "closed" : "open",
    htmlUrl: asStr(rec.html_url),
    authorLogin: asStr(userRec?.login),
    labels: parseLabels(rec.labels),
  };
}

/** Verifies GitHub's `X-Hub-Signature-256: sha256=<hex>` HMAC in constant time. */
export function verifyGitHubHmac(params: {
  readonly rawBody: Uint8Array;
  readonly headers: Headers;
  readonly secret: string;
}): boolean {
  const header = params.headers.get("x-hub-signature-256");
  if (header === null || params.secret.length === 0 || !header.startsWith("sha256=")) {
    return false;
  }
  const providedHex = header.slice("sha256=".length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }
  const expectedHex = createHmac("sha256", params.secret).update(params.rawBody).digest("hex");
  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(providedHex, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function parsePush(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const pusherRec = asRecord(wire.pusher);
  return parsedWebhookEvent(GitHubPushEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      ref: asStr(wire.ref),
      before: asStr(wire.before),
      after: asStr(wire.after),
      created: asBool(wire.created),
      deleted: asBool(wire.deleted),
      forced: asBool(wire.forced),
      compareUrl: asStr(wire.compare),
      pusherName: asStr(pusherRec?.name),
      repository: repo,
      sender,
      headCommit: parseCommit(wire.head_commit),
      commits: parseCommits(wire.commits),
    },
  });
}

function parsePullRequestEvent(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const pr = parsePullRequest(wire.pull_request);
  if (pr === null) {
    return { kind: "invalid", reason: "missing pull_request object" };
  }
  return parsedWebhookEvent(GitHubPullRequestEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      number: asInt(wire.number, pr.number),
      pullRequest: pr,
      repository: repo,
      sender,
    },
  });
}

function parsePullRequestReview(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const reviewRec = asRecord(wire.review);
  const prRec = asRecord(wire.pull_request);
  const prNumber = asInt(prRec?.number);
  if (reviewRec === null || prNumber < 1) {
    return { kind: "invalid", reason: "missing review or pull_request" };
  }
  const userRec = asRecord(reviewRec.user);
  return parsedWebhookEvent(GitHubPullRequestReviewEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      review: {
        id: asInt(reviewRec.id),
        state: asStr(reviewRec.state),
        body: asStr(reviewRec.body),
        htmlUrl: asStr(reviewRec.html_url),
        commitId: asStr(reviewRec.commit_id),
        authorLogin: asStr(userRec?.login),
      },
      pullRequestNumber: prNumber,
      pullRequestTitle: asStr(prRec?.title),
      pullRequestUrl: asStr(prRec?.html_url),
      repository: repo,
      sender,
    },
  });
}

function parseIssuesEvent(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const issue = parseIssue(wire.issue);
  if (issue === null) {
    return { kind: "invalid", reason: "missing issue object" };
  }
  return parsedWebhookEvent(GitHubIssuesEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      issue,
      repository: repo,
      sender,
    },
  });
}

function parseIssueComment(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const issueRec = asRecord(wire.issue);
  const commentRec = asRecord(wire.comment);
  const issueNumber = asInt(issueRec?.number);
  if (issueRec === null || commentRec === null || issueNumber < 1) {
    return { kind: "invalid", reason: "missing issue or comment object" };
  }
  const userRec = asRecord(commentRec.user);
  return parsedWebhookEvent(GitHubIssueCommentEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      issueNumber,
      issueTitle: asStr(issueRec.title),
      isPullRequest: asRecord(issueRec.pull_request) !== null,
      comment: {
        id: asInt(commentRec.id),
        body: asStr(commentRec.body),
        htmlUrl: asStr(commentRec.html_url),
        authorLogin: asStr(userRec?.login),
      },
      repository: repo,
      sender,
    },
  });
}

function parseWorkflowRun(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const runRec = asRecord(wire.workflow_run);
  if (runRec === null) {
    return { kind: "invalid", reason: "missing workflow_run object" };
  }
  return parsedWebhookEvent(GitHubWorkflowRunEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      workflowRun: {
        id: asInt(runRec.id),
        name: asStr(runRec.name),
        event: asStr(runRec.event),
        status: asStr(runRec.status),
        conclusion: typeof runRec.conclusion === "string" ? runRec.conclusion : null,
        headBranch: asStr(runRec.head_branch),
        headSha: asStr(runRec.head_sha),
        runNumber: asInt(runRec.run_number),
        htmlUrl: asStr(runRec.html_url),
      },
      repository: repo,
      sender,
    },
  });
}

function parseCheckRun(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const runRec = asRecord(wire.check_run);
  if (runRec === null) {
    return { kind: "invalid", reason: "missing check_run object" };
  }
  return parsedWebhookEvent(GitHubCheckRunEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      checkRun: {
        id: asInt(runRec.id),
        name: asStr(runRec.name),
        status: asStr(runRec.status),
        conclusion: typeof runRec.conclusion === "string" ? runRec.conclusion : null,
        headSha: asStr(runRec.head_sha),
        htmlUrl: asStr(runRec.html_url),
      },
      repository: repo,
      sender,
    },
  });
}

function parseRelease(
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult {
  const relRec = asRecord(wire.release);
  if (relRec === null) {
    return { kind: "invalid", reason: "missing release object" };
  }
  return parsedWebhookEvent(GitHubReleaseEvent, {
    deliveryId,
    rawPayloadJson,
    payload: {
      action: asStr(wire.action),
      release: {
        id: asInt(relRec.id),
        tagName: asStr(relRec.tag_name),
        name: asStr(relRec.name),
        body: asStr(relRec.body),
        draft: asBool(relRec.draft),
        prerelease: asBool(relRec.prerelease),
        htmlUrl: asStr(relRec.html_url),
      },
      repository: repo,
      sender,
    },
  });
}

function parseModeledGitHubEvent(
  eventName: string,
  wire: WireRecord,
  repo: GitHubRepository,
  sender: GitHubUser | null,
  deliveryId: string,
  rawPayloadJson: string,
): ParseWebhookResult | null {
  switch (eventName) {
    case "push":
      return parsePush(wire, repo, sender, deliveryId, rawPayloadJson);
    case "pull_request":
      return parsePullRequestEvent(wire, repo, sender, deliveryId, rawPayloadJson);
    case "pull_request_review":
      return parsePullRequestReview(wire, repo, sender, deliveryId, rawPayloadJson);
    case "issues":
      return parseIssuesEvent(wire, repo, sender, deliveryId, rawPayloadJson);
    case "issue_comment":
      return parseIssueComment(wire, repo, sender, deliveryId, rawPayloadJson);
    case "workflow_run":
      return parseWorkflowRun(wire, repo, sender, deliveryId, rawPayloadJson);
    case "check_run":
      return parseCheckRun(wire, repo, sender, deliveryId, rawPayloadJson);
    case "release":
      return parseRelease(wire, repo, sender, deliveryId, rawPayloadJson);
    default:
      return null;
  }
}

/** Anti-corruption parser turning verified GitHub wire JSON into typed Pi Roam domain events. */
export function parseGitHubWebhook(params: {
  readonly rawBody: Uint8Array;
  readonly headers: Headers;
}): ParseWebhookResult {
  const eventName =
    params.headers.get("x-github-event")?.trim() ||
    params.headers.get("x-hook-gate-event")?.trim() ||
    "";
  if (eventName === "ping") {
    return { kind: "ignored", reason: "ping" };
  }

  let rawText: string;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(params.rawBody);
  } catch {
    return { kind: "invalid", reason: "invalid utf-8 body" };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText) as unknown;
  } catch {
    return { kind: "invalid", reason: "invalid json body" };
  }

  const wire = asRecord(decoded);
  if (wire === null) {
    return { kind: "invalid", reason: "expected json object payload" };
  }

  const deliveryId =
    params.headers.get("x-github-delivery")?.trim() ||
    params.headers.get("idempotency-key")?.trim() ||
    createHash("sha256").update(params.rawBody).digest("hex");
  const sender = parseUser(wire.sender);
  const repo = parseRepository(wire.repository);

  if (repo !== null) {
    const modeled = parseModeledGitHubEvent(eventName, wire, repo, sender, deliveryId, rawText);
    if (modeled !== null) {
      return modeled;
    }
  }

  return parsedWebhookEvent(GitHubOtherEvent, {
    deliveryId,
    rawPayloadJson: rawText,
    payload: {
      rawEvent: eventName || "unknown",
      action: typeof wire.action === "string" ? wire.action : null,
      repositoryFullName: repo?.fullName ?? "",
      senderLogin: sender?.login ?? null,
      bodyJson: rawText,
    },
  });
}
