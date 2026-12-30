import { arr, event, int, method, nul, obj, str } from "@earendil-works/pi-roam/v1";
import {
  GitHubCheckRunPayload,
  GitHubCheckSummary,
  GitHubIssueCommentPayload,
  GitHubIssuesPayload,
  GitHubPrBoardSummary,
  GitHubPullRequestPayload,
  GitHubPullRequestReviewPayload,
  GitHubPushPayload,
  GitHubReleasePayload,
  GitHubTrackedPullRequest,
  GitHubWorkflowRunPayload,
} from "./contract.ts";
import { githubPlugin } from "./plugin.ts";

/** Internal server-local event bus fanning out typed Chord events to `GitHubWebhookSource` holders. */
export const GitHubEventBus = githubPlugin.local("event-bus", {
  version: 1,
  params: {},
  members: {
    push: event(GitHubPushPayload),
    pullRequest: event(GitHubPullRequestPayload),
    pullRequestReview: event(GitHubPullRequestReviewPayload),
    issues: event(GitHubIssuesPayload),
    issueComment: event(GitHubIssueCommentPayload),
    workflowRun: event(GitHubWorkflowRunPayload),
    checkRun: event(GitHubCheckRunPayload),
    releaseEvent: event(GitHubReleasePayload),
    publish: method(obj({ eventId: str(), payloadJson: str() }), nul()),
  },
});

/** Server-local persisted storage for the live Pull Requests board shown in the Coding app. */
export const GitHubPrBoardStorage = githubPlugin.local("pr-board-storage", {
  version: 1,
  params: {},
  members: {
    snapshot: GitHubPrBoardSummary,
    replaceSynced: method(
      obj({
        syncedAt: int({ min: 0 }),
        repos: arr(str()),
        pullRequests: arr(GitHubTrackedPullRequest),
      }),
      GitHubPrBoardSummary,
    ),
    upsertFromPullRequestEvent: method(GitHubPullRequestPayload, nul()),
    applyReviewEvent: method(GitHubPullRequestReviewPayload, nul()),
    applyCheckUpdate: method(
      obj({
        repo: str(),
        headSha: str(),
        check: GitHubCheckSummary,
      }),
      nul(),
    ),
  },
});
