import {
  arr,
  bool,
  editor,
  type IdOf,
  int,
  method,
  nul,
  obj,
  oneOf,
  opt,
  type Static,
  str,
  union,
  viewer,
} from "@earendil-works/pi-roam/v1";
import { defineSecret } from "igouss-secrets/contract";
import { defineWebhookEvent, WebhookSource } from "igouss-webhooks/contract";
import { messages } from "./messages.ts";
import { GITHUB_SOURCE_SLUG, githubPlugin } from "./plugin.ts";

export { GITHUB_SOURCE_SLUG };

/** Typed secret token for the GitHub App ID in the host-mounted `system` namespace. */
export const GitHubAppIdSecret = defineSecret({
  namespace: "system",
  key: "github/app-id",
  label: "GitHub App ID",
  description: "Numeric GitHub App ID used to mint short-lived installation tokens.",
});

/** Typed secret token for the GitHub App slug in the host-mounted `system` namespace. */
export const GitHubAppSlugSecret = defineSecret({
  namespace: "system",
  key: "github/app-slug",
  label: "GitHub App Slug",
  description: "GitHub App slug (display identity of the bot account).",
});

/** Typed secret token for the GitHub App Installation ID in the host-mounted `system` namespace. */
export const GitHubInstallationIdSecret = defineSecret({
  namespace: "system",
  key: "github/installation-id",
  label: "GitHub App Installation ID",
  description: "Installation ID granting repository access to the GitHub App.",
});

/** Typed secret token for the GitHub App RSA private key PEM in the host-mounted `system` namespace. */
export const GitHubPrivateKeySecret = defineSecret({
  namespace: "system",
  key: "github/private-key",
  label: "GitHub App Private Key",
  description: "PEM private key used to sign RS256 GitHub App JWTs (server-only).",
});

/** Typed secret token for an optional fallback GitHub PAT in the host-mounted `system` namespace. */
export const GitHubTokenSecret = defineSecret({
  namespace: "system",
  key: "github/token",
  label: "GitHub API Token",
  description:
    "Optional fallback personal access token when GitHub App credentials are not configured.",
});

/** Typed secret token for the shared Bearer token authenticating forwarded GitHub webhooks. */
export const GitHubWebhookBearerTokenSecret = defineSecret({
  namespace: "system",
  key: "webhooks/github-token",
  label: "GitHub Webhook Bearer Token",
  description: "Shared bearer token authenticating forwarded GitHub webhooks.",
});

/** Typed secret token for an optional HMAC-SHA256 secret verifying direct GitHub webhooks. */
export const GitHubWebhookSigningSecret = defineSecret({
  namespace: "system",
  key: "webhooks/github-secret",
  label: "GitHub Webhook Signing Secret",
  description: "Optional HMAC-SHA256 signing secret for direct GitHub webhooks.",
});

/** Normalized GitHub user / actor summary. */
export const GitHubUser = obj({
  id: int(),
  login: str(),
  htmlUrl: str(),
});
export type GitHubUser = Static<typeof GitHubUser>;

/** Normalized GitHub repository metadata. */
export const GitHubRepository = obj({
  id: int(),
  name: str(),
  fullName: str(),
  isPrivate: bool(),
  defaultBranch: str(),
  htmlUrl: str(),
  ownerLogin: str(),
});
export type GitHubRepository = Static<typeof GitHubRepository>;

/** Normalized GitHub issue / PR label. */
export const GitHubLabel = obj({
  name: str(),
  color: str(),
});
export type GitHubLabel = Static<typeof GitHubLabel>;

/** Git branch/commit ref attached to a pull request head or base. */
export const GitHubBranchRef = obj({
  ref: str(),
  sha: str(),
  label: str(),
});
export type GitHubBranchRef = Static<typeof GitHubBranchRef>;

/** Summary of a commit included in a push event. */
export const GitHubCommitSummary = obj({
  id: str(),
  message: str(),
  url: str(),
  authorName: str(),
  timestamp: str(),
});
export type GitHubCommitSummary = Static<typeof GitHubCommitSummary>;

/** Normalized GitHub pull request object. */
export const GitHubPullRequest = obj({
  id: int(),
  number: int({ min: 1 }),
  title: str(),
  body: str(),
  state: oneOf("open", "closed"),
  draft: bool(),
  merged: bool(),
  htmlUrl: str(),
  authorLogin: str(),
  head: GitHubBranchRef,
  base: GitHubBranchRef,
  labels: arr(GitHubLabel),
});
export type GitHubPullRequest = Static<typeof GitHubPullRequest>;

/** Normalized GitHub issue object. */
export const GitHubIssue = obj({
  id: int(),
  number: int({ min: 1 }),
  title: str(),
  body: str(),
  state: oneOf("open", "closed"),
  htmlUrl: str(),
  authorLogin: str(),
  labels: arr(GitHubLabel),
});
export type GitHubIssue = Static<typeof GitHubIssue>;

/** Normalized GitHub `push` event payload. */
export const GitHubPushPayload = obj({
  ref: str(),
  before: str(),
  after: str(),
  created: bool(),
  deleted: bool(),
  forced: bool(),
  compareUrl: str(),
  pusherName: str(),
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
  headCommit: union([GitHubCommitSummary, nul()]),
  commits: arr(GitHubCommitSummary),
});
export type GitHubPushPayload = Static<typeof GitHubPushPayload>;

/** Typed event token for GitHub `push` webhooks. */
export const GitHubPushEvent = defineWebhookEvent({
  id: "igouss.github.push",
  source: GITHUB_SOURCE_SLUG,
  label: "Push",
  schema: GitHubPushPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName} (${p.ref})`,
    action: p.deleted ? "deleted" : p.created ? "created" : "pushed",
    actor: p.sender?.login ?? (p.pusherName || null),
  }),
});

/** Normalized GitHub `pull_request` event payload. */
export const GitHubPullRequestPayload = obj({
  action: str(),
  number: int({ min: 1 }),
  pullRequest: GitHubPullRequest,
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubPullRequestPayload = Static<typeof GitHubPullRequestPayload>;

/** Typed event token for GitHub `pull_request` webhooks. */
export const GitHubPullRequestEvent = defineWebhookEvent({
  id: "igouss.github.pull_request",
  source: GITHUB_SOURCE_SLUG,
  label: "Pull Request",
  schema: GitHubPullRequestPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName}#${String(p.number)}`,
    action: p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Normalized GitHub `pull_request_review` event payload. */
export const GitHubPullRequestReviewPayload = obj({
  action: str(),
  review: obj({
    id: int(),
    state: str(),
    body: str(),
    htmlUrl: str(),
    commitId: str(),
    authorLogin: str(),
  }),
  pullRequestNumber: int({ min: 1 }),
  pullRequestTitle: str(),
  pullRequestUrl: str(),
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubPullRequestReviewPayload = Static<typeof GitHubPullRequestReviewPayload>;

/** Typed event token for GitHub `pull_request_review` webhooks. */
export const GitHubPullRequestReviewEvent = defineWebhookEvent({
  id: "igouss.github.pull_request_review",
  source: GITHUB_SOURCE_SLUG,
  label: "PR Review",
  schema: GitHubPullRequestReviewPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName}#${String(p.pullRequestNumber)}`,
    action: p.review.state || p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Normalized GitHub `issues` event payload. */
export const GitHubIssuesPayload = obj({
  action: str(),
  issue: GitHubIssue,
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubIssuesPayload = Static<typeof GitHubIssuesPayload>;

/** Typed event token for GitHub `issues` webhooks. */
export const GitHubIssuesEvent = defineWebhookEvent({
  id: "igouss.github.issues",
  source: GITHUB_SOURCE_SLUG,
  label: "Issue",
  schema: GitHubIssuesPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName}#${String(p.issue.number)}`,
    action: p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Normalized GitHub `issue_comment` event payload. */
export const GitHubIssueCommentPayload = obj({
  action: str(),
  issueNumber: int({ min: 1 }),
  issueTitle: str(),
  isPullRequest: bool(),
  comment: obj({
    id: int(),
    body: str(),
    htmlUrl: str(),
    authorLogin: str(),
  }),
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubIssueCommentPayload = Static<typeof GitHubIssueCommentPayload>;

/** Typed event token for GitHub `issue_comment` webhooks. */
export const GitHubIssueCommentEvent = defineWebhookEvent({
  id: "igouss.github.issue_comment",
  source: GITHUB_SOURCE_SLUG,
  label: "Issue Comment",
  schema: GitHubIssueCommentPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName}#${String(p.issueNumber)}`,
    action: p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Normalized GitHub `workflow_run` event payload. */
export const GitHubWorkflowRunPayload = obj({
  action: str(),
  workflowRun: obj({
    id: int(),
    name: str(),
    event: str(),
    status: str(),
    conclusion: union([str(), nul()]),
    headBranch: str(),
    headSha: str(),
    runNumber: int(),
    htmlUrl: str(),
  }),
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubWorkflowRunPayload = Static<typeof GitHubWorkflowRunPayload>;

/** Typed event token for GitHub `workflow_run` webhooks. */
export const GitHubWorkflowRunEvent = defineWebhookEvent({
  id: "igouss.github.workflow_run",
  source: GITHUB_SOURCE_SLUG,
  label: "Workflow Run",
  schema: GitHubWorkflowRunPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName} · ${p.workflowRun.name}`,
    action: p.workflowRun.conclusion ?? p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Normalized GitHub `check_run` event payload. */
export const GitHubCheckRunPayload = obj({
  action: str(),
  checkRun: obj({
    id: int(),
    name: str(),
    status: str(),
    conclusion: union([str(), nul()]),
    headSha: str(),
    htmlUrl: str(),
  }),
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubCheckRunPayload = Static<typeof GitHubCheckRunPayload>;

/** Typed event token for GitHub `check_run` webhooks. */
export const GitHubCheckRunEvent = defineWebhookEvent({
  id: "igouss.github.check_run",
  source: GITHUB_SOURCE_SLUG,
  label: "Check Run",
  schema: GitHubCheckRunPayload,
  describe: (p) => ({
    subject: `${p.repository.fullName} · ${p.checkRun.name}`,
    action: p.checkRun.conclusion ?? p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Normalized GitHub `release` event payload. */
export const GitHubReleasePayload = obj({
  action: str(),
  release: obj({
    id: int(),
    tagName: str(),
    name: str(),
    body: str(),
    draft: bool(),
    prerelease: bool(),
    htmlUrl: str(),
  }),
  repository: GitHubRepository,
  sender: union([GitHubUser, nul()]),
});
export type GitHubReleasePayload = Static<typeof GitHubReleasePayload>;

/** Typed event token for GitHub `release` webhooks. */
export const GitHubReleaseEvent = defineWebhookEvent({
  id: "igouss.github.release",
  source: GITHUB_SOURCE_SLUG,
  label: "Release",
  schema: GitHubReleasePayload,
  describe: (p) => ({
    subject: `${p.repository.fullName} ${p.release.tagName}`,
    action: p.action,
    actor: p.sender?.login ?? null,
  }),
});

/** Typed fallback payload for GitHub webhook event types not yet explicitly modeled. */
export const GitHubOtherPayload = obj({
  rawEvent: str(),
  action: union([str(), nul()]),
  repositoryFullName: str(),
  senderLogin: union([str(), nul()]),
  bodyJson: str(),
});
export type GitHubOtherPayload = Static<typeof GitHubOtherPayload>;

/** Typed fallback event token for unmodeled GitHub webhook events. */
export const GitHubOtherEvent = defineWebhookEvent({
  id: "igouss.github.other",
  source: GITHUB_SOURCE_SLUG,
  label: "GitHub Event",
  schema: GitHubOtherPayload,
  describe: (p) => ({
    subject: p.repositoryFullName || p.rawEvent,
    action: p.action ?? p.rawEvent,
    actor: p.senderLogin,
  }),
});

/** Valid GitHub repository full name (`owner/repo`). */
export const GitHubRepoFullName = str({
  min: 3,
  max: 200,
  pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$",
});
export type GitHubRepoFullName = Static<typeof GitHubRepoFullName>;

/** Non-secret GitHub API authentication status (never exposes keys or tokens). */
export const GitHubApiAuthStatus = obj({
  configured: bool(),
  mode: oneOf("app", "token", "none"),
  appSlug: union([str(), nul()]),
});
export type GitHubApiAuthStatus = Static<typeof GitHubApiAuthStatus>;

/** One changed file in a GitHub pull request. */
export const GitHubPullRequestFile = obj({
  filename: str(),
  status: str(),
  additions: int({ min: 0 }),
  deletions: int({ min: 0 }),
  changes: int({ min: 0 }),
  patch: union([str(), nul()]),
});
export type GitHubPullRequestFile = Static<typeof GitHubPullRequestFile>;

/** Unified PR conversation or inline review comment. */
export const GitHubPullRequestComment = obj({
  id: int(),
  kind: oneOf("issue", "review"),
  authorLogin: str(),
  body: str(),
  path: union([str(), nul()]),
  line: union([int(), nul()]),
  createdAt: str(),
  htmlUrl: str(),
});
export type GitHubPullRequestComment = Static<typeof GitHubPullRequestComment>;

/** Inline file/line comment attached to a submitted PR review. */
export const GitHubReviewInlineComment = obj({
  path: str({ min: 1, max: 500 }),
  line: int({ min: 1 }),
  side: opt(oneOf("LEFT", "RIGHT")),
  body: str({ min: 1, max: 65536 }),
});
export type GitHubReviewInlineComment = Static<typeof GitHubReviewInlineComment>;

/** Result of posting a PR conversation comment. */
export const GitHubCreatedComment = obj({
  id: int(),
  htmlUrl: str(),
  authorLogin: str(),
});
export type GitHubCreatedComment = Static<typeof GitHubCreatedComment>;

/** Result of submitting a PR review (`COMMENT`, `APPROVE`, or `REQUEST_CHANGES`). */
export const GitHubSubmittedReview = obj({
  id: int(),
  state: str(),
  htmlUrl: str(),
  authorLogin: str(),
});
export type GitHubSubmittedReview = Static<typeof GitHubSubmittedReview>;

/** UTF-8 file content fetched from a GitHub repository ref. */
export const GitHubFileContent = obj({
  path: str(),
  sha: str(),
  content: str(),
});
export type GitHubFileContent = Static<typeof GitHubFileContent>;

/** Unified diff of a pull request with truncation metadata. */
export const GitHubPullRequestDiff = obj({
  diff: str(),
  truncated: bool(),
});
export type GitHubPullRequestDiff = Static<typeof GitHubPullRequestDiff>;

/** GitHub commit status state. */
export const GitHubCommitStatusState = oneOf("pending", "success", "failure", "error");
export type GitHubCommitStatusState = Static<typeof GitHubCommitStatusState>;

/** Created GitHub commit status check. */
export const GitHubCommitStatusResult = obj({
  id: int(),
  state: GitHubCommitStatusState,
  context: str(),
  description: str(),
  targetUrl: union([str(), nul()]),
});
export type GitHubCommitStatusResult = Static<typeof GitHubCommitStatusResult>;

/** Normalized CI check run or commit status item shown on a pull request. */
export const GitHubCheckSummary = obj({
  name: str(),
  status: oneOf("pending", "success", "failure", "neutral"),
  description: str(),
  targetUrl: union([str(), nul()]),
});
export type GitHubCheckSummary = Static<typeof GitHubCheckSummary>;

/** Aggregate CI status and individual checks for a commit SHA. */
export const GitHubCommitChecks = obj({
  ciState: oneOf("pending", "success", "failure", "unknown"),
  checks: arr(GitHubCheckSummary),
});
export type GitHubCommitChecks = Static<typeof GitHubCommitChecks>;

/** Review decision/state summary for a tracked pull request. */
export const GitHubPrReviewState = oneOf("approved", "changes_requested", "commented", "pending");
export type GitHubPrReviewState = Static<typeof GitHubPrReviewState>;

/** One tracked pull request displayed in the Coding app rail and Pull Requests view. */
export const GitHubTrackedPullRequest = obj({
  key: str({ min: 1, max: 250 }),
  repo: GitHubRepoFullName,
  number: int({ min: 1 }),
  title: str({ max: 500 }),
  state: oneOf("open", "closed"),
  draft: bool(),
  merged: bool(),
  htmlUrl: str({ max: 1000 }),
  authorLogin: str({ max: 200 }),
  headRef: str({ max: 200 }),
  headSha: str({ max: 100 }),
  baseRef: str({ max: 200 }),
  labels: arr(GitHubLabel),
  reviewState: GitHubPrReviewState,
  ciState: oneOf("pending", "success", "failure", "unknown"),
  checks: arr(GitHubCheckSummary),
  updatedAt: int({ min: 0 }),
});
export type GitHubTrackedPullRequest = Static<typeof GitHubTrackedPullRequest>;

/** Persisted live snapshot of tracked pull requests across your repositories. */
export const GitHubPrBoardSummary = obj({
  syncedAt: union([int({ min: 0 }), nul()]),
  repos: arr(str()),
  pullRequests: arr(GitHubTrackedPullRequest),
});
export type GitHubPrBoardSummary = Static<typeof GitHubPrBoardSummary>;

/** Main Pull Requests dashboard view on `GitHubWebhookSource`, opened from the Coding app rail. */
export const GitHubPullRequestsView = githubPlugin.view("pull-requests");

/**
 * Global singleton `WebhookSource` for GitHub, seeded in Pi.
 * Inherits all `WebhookSource` management/vault/replay members, adds strongly-typed
 * native Chord `events` for modeled GitHub webhooks, maintains a live Pull Requests board
 * for the Coding app, and exposes server-authenticated GitHub PR read/review methods
 * backed by `igouss.secrets` (GitHub App or fallback token).
 */
export const GitHubWebhookSource = githubPlugin.thing("webhooks", {
  implements: WebhookSource,
  version: 1,
  seed: { name: "GitHub", input: {} },
  input: obj({}),
  state: {
    pullRequests: GitHubPrBoardSummary,
  },
  methods: {
    apiStatus: method(obj({}), GitHubApiAuthStatus),
    syncPullRequests: method(
      obj({ repos: opt(arr(GitHubRepoFullName)) }),
      GitHubPrBoardSummary,
    ),
    getCommitChecks: method(
      obj({ repo: GitHubRepoFullName, sha: str({ min: 1, max: 64 }) }),
      GitHubCommitChecks,
    ),
    getPullRequest: method(
      obj({ repo: GitHubRepoFullName, pullNumber: int({ min: 1 }) }),
      GitHubPullRequest,
    ),
    listPullRequestFiles: method(
      obj({ repo: GitHubRepoFullName, pullNumber: int({ min: 1 }) }),
      arr(GitHubPullRequestFile),
    ),
    listPullRequestComments: method(
      obj({ repo: GitHubRepoFullName, pullNumber: int({ min: 1 }) }),
      arr(GitHubPullRequestComment),
    ),
    commentOnPullRequest: method(
      obj({
        repo: GitHubRepoFullName,
        pullNumber: int({ min: 1 }),
        body: str({ min: 1, max: 65536 }),
      }),
      GitHubCreatedComment,
    ),
    submitPullRequestReview: method(
      obj({
        repo: GitHubRepoFullName,
        pullNumber: int({ min: 1 }),
        event: oneOf("COMMENT", "APPROVE", "REQUEST_CHANGES"),
        body: opt(str({ max: 65536 })),
        commitId: opt(str({ max: 64 })),
        comments: opt(arr(GitHubReviewInlineComment)),
      }),
      GitHubSubmittedReview,
    ),
  },
  events: {
    push: GitHubPushPayload,
    pullRequest: GitHubPullRequestPayload,
    pullRequestReview: GitHubPullRequestReviewPayload,
    issues: GitHubIssuesPayload,
    issueComment: GitHubIssueCommentPayload,
    workflowRun: GitHubWorkflowRunPayload,
    checkRun: GitHubCheckRunPayload,
    releaseEvent: GitHubReleasePayload,
  },
  ticks: {
    events: {
      label: messages.message("tickEvents"),
      for: "all",
      gives: [
        "push",
        "pullRequest",
        "pullRequestReview",
        "issues",
        "issueComment",
        "workflowRun",
        "checkRun",
        "releaseEvent",
      ],
      atLeast: viewer,
    },
    githubRead: {
      label: messages.message("tickGitHubRead"),
      for: "all",
      gives: [
        "pullRequests",
        "apiStatus",
        "syncPullRequests",
        "getCommitChecks",
        "getPullRequest",
        "listPullRequestFiles",
        "listPullRequestComments",
      ],
      atLeast: viewer,
    },
    githubWrite: {
      label: messages.message("tickGitHubWrite"),
      for: "all",
      gives: ["githubRead", "commentOnPullRequest", "submitPullRequestReview"],
      atLeast: editor,
    },
  },
});

export type GitHubWebhookSourceId = IdOf<typeof GitHubWebhookSource>;
export const GitHubWebhookSourceId = str<GitHubWebhookSourceId>({ min: 1, max: 200 });
