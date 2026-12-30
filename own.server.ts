import { event, method, nul, obj, str } from "@earendil-works/pi-roam/v1";
import {
  GitHubCheckRunPayload,
  GitHubIssueCommentPayload,
  GitHubIssuesPayload,
  GitHubPullRequestPayload,
  GitHubPullRequestReviewPayload,
  GitHubPushPayload,
  GitHubReleasePayload,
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
