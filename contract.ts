import {
  arr,
  bool,
  type IdOf,
  int,
  nul,
  obj,
  oneOf,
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

/** Typed secret token for the GitHub API PAT/App token in the host-mounted `system` namespace. */
export const GitHubTokenSecret = defineSecret({
  namespace: "system",
  key: "github/token",
  label: "GitHub API Token",
  description: "Personal access token or GitHub App token used by plugins calling the GitHub API.",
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

/**
 * Global singleton `WebhookSource` for GitHub, seeded in Pi.
 * Inherits all `WebhookSource` management/vault/replay members and adds strongly-typed
 * native Chord `events` for every modeled GitHub webhook event.
 */
export const GitHubWebhookSource = githubPlugin.thing("webhooks", {
  implements: WebhookSource,
  version: 1,
  seed: { name: "GitHub", input: {} },
  input: obj({}),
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
  },
});

export type GitHubWebhookSourceId = IdOf<typeof GitHubWebhookSource>;
export const GitHubWebhookSourceId = str<GitHubWebhookSourceId>({ min: 1, max: 200 });
