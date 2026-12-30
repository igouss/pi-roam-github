import {
  agentKind,
  agentTool,
  arr,
  defineFacet,
  described,
  int,
  nul,
  obj,
  oneOf,
  opt,
  str,
  union,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
  answered,
  defineTool,
  getThingWith,
  thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  RegisteredSubscriberInfo,
  WebhookDeliveryDetail,
  WebhookDeliverySummary,
  WebhookSourceSettings,
} from "igouss-webhooks/contract";
import {
  GitHubCreatedComment,
  GitHubPullRequest,
  GitHubPullRequestComment,
  GitHubPullRequestFile,
  GitHubRepoFullName,
  GitHubReviewInlineComment,
  GitHubSubmittedReview,
  GitHubWebhookSource,
  GitHubWebhookSourceId,
} from "./contract.ts";

const SOURCE_FROM =
  `\`source\` from ${agentTool(Workspace.name, "things")}({ kind: "${agentKind(GitHubWebhookSource.name)}" }) ` +
  "(the seeded Global GitHub thing)";

const SourceParam = described(GitHubWebhookSourceId, `The GitHub thing: ${SOURCE_FROM}.`);
const RepoParam = described(GitHubRepoFullName, "Repository full name (owner/repo).");
const PullNumberParam = described(int({ min: 1 }), "Pull request number.");

export default defineFacet((_host, self) => {
  thingTools(self, GitHubWebhookSource, {
    description:
      "GitHub: inspect typed webhook deliveries and read/comment/review GitHub pull requests via server-authenticated GitHub App credentials (never exposes tokens or private keys).",
    tools: () => [
      statusTool(),
      listDeliveriesTool(),
      getDeliveryTool(),
      getPrTool(),
      listPrFilesTool(),
      listPrCommentsTool(),
      commentPrTool(),
      submitPrReviewTool(),
    ],
  });
});

function statusTool() {
  return defineTool({
    name: "status",
    description: `Reads non-secret GitHub webhook settings, subscribed plugins, and last delivery timestamp (${SOURCE_FROM}).`,
    parameters: obj({ source: SourceParam }),
    structuredOutputSchema: obj({
      settings: WebhookSourceSettings,
      subscribers: arr(RegisteredSubscriberInfo),
      lastDeliveryAt: union([int({ min: 0 }), nul()]),
      deliveryCount: int({ min: 0 }),
    }),
    replay: "safe",
    execute: async ({ source }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "agentTools", ctx);
          return {
            settings: access.settings.value,
            subscribers: access.subscribers.value,
            lastDeliveryAt: access.lastDeliveryAt.value,
            deliveryCount: access.deliveries.value.length,
          };
        }, context),
      ),
  });
}

function listDeliveriesTool() {
  return defineTool({
    name: "list-deliveries",
    description: `Lists recent typed GitHub webhook deliveries with optional event/subject/timestamp filters (${SOURCE_FROM}).`,
    parameters: obj({
      source: SourceParam,
      eventId: opt(
        described(
          str({ min: 1, max: 200 }),
          "Filter by typed event ID (e.g. igouss.github.pull_request).",
        ),
      ),
      subject: opt(described(str({ min: 1, max: 256 }), "Filter by exact event subject.")),
      since: opt(described(int({ min: 0 }), "Only include deliveries at or after this epoch ms.")),
      first: opt(
        described(int({ min: 1, max: 200 }), "Maximum deliveries to return (default 50)."),
      ),
    }),
    structuredOutputSchema: obj({ deliveries: arr(WebhookDeliverySummary) }),
    replay: "safe",
    execute: async ({ source, eventId, subject, since, first }, _api, context) =>
      answered({
        deliveries: await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "agentTools", ctx);
          return access.listDeliveries(
            {
              ...(eventId === undefined ? {} : { eventId }),
              ...(subject === undefined ? {} : { subject }),
              ...(since === undefined ? {} : { since }),
              ...(first === undefined ? {} : { first }),
            },
            ctx,
          );
        }, context),
      }),
  });
}

function getDeliveryTool() {
  return defineTool({
    name: "get-delivery",
    description: `Fetches a single recorded GitHub webhook delivery including its normalized typed payload and subscriber outcomes (${SOURCE_FROM}).`,
    parameters: obj({
      source: SourceParam,
      id: described(str({ min: 1, max: 128 }), "Internal delivery ID returned by list-deliveries."),
    }),
    structuredOutputSchema: WebhookDeliveryDetail,
    replay: "safe",
    execute: async ({ source, id }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "agentTools", ctx);
          return access.getDelivery({ id }, ctx);
        }, context),
      ),
  });
}

function getPrTool() {
  return defineTool({
    name: "get-pr",
    description: `Reads a GitHub pull request's metadata, title, body, branches, and labels (${SOURCE_FROM}).`,
    parameters: obj({ source: SourceParam, repo: RepoParam, pullNumber: PullNumberParam }),
    structuredOutputSchema: GitHubPullRequest,
    replay: "safe",
    execute: async ({ source, repo, pullNumber }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "githubRead", ctx);
          return access.getPullRequest({ repo, pullNumber }, ctx);
        }, context),
      ),
  });
}

function listPrFilesTool() {
  return defineTool({
    name: "list-pr-files",
    description: `Lists changed files and unified diff patches for a GitHub pull request (${SOURCE_FROM}).`,
    parameters: obj({ source: SourceParam, repo: RepoParam, pullNumber: PullNumberParam }),
    structuredOutputSchema: obj({ files: arr(GitHubPullRequestFile) }),
    replay: "safe",
    execute: async ({ source, repo, pullNumber }, _api, context) =>
      answered({
        files: await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "githubRead", ctx);
          return access.listPullRequestFiles({ repo, pullNumber }, ctx);
        }, context),
      }),
  });
}

function listPrCommentsTool() {
  return defineTool({
    name: "list-pr-comments",
    description: `Lists conversation and inline review comments on a GitHub pull request (${SOURCE_FROM}).`,
    parameters: obj({ source: SourceParam, repo: RepoParam, pullNumber: PullNumberParam }),
    structuredOutputSchema: obj({ comments: arr(GitHubPullRequestComment) }),
    replay: "safe",
    execute: async ({ source, repo, pullNumber }, _api, context) =>
      answered({
        comments: await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "githubRead", ctx);
          return access.listPullRequestComments({ repo, pullNumber }, ctx);
        }, context),
      }),
  });
}

function commentPrTool() {
  return defineTool({
    name: "comment-pr",
    description: `Posts a conversation comment on a GitHub pull request (${SOURCE_FROM}).`,
    parameters: obj({
      source: SourceParam,
      repo: RepoParam,
      pullNumber: PullNumberParam,
      body: described(str({ min: 1, max: 65536 }), "Markdown comment body to post."),
    }),
    structuredOutputSchema: GitHubCreatedComment,
    replay: "unsafe",
    execute: async ({ source, repo, pullNumber, body }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "githubWrite", ctx);
          return access.commentOnPullRequest({ repo, pullNumber, body }, ctx);
        }, context),
      ),
  });
}

function submitPrReviewTool() {
  return defineTool({
    name: "submit-pr-review",
    description: `Submits a pull request review (COMMENT, APPROVE, or REQUEST_CHANGES) with optional inline file/line comments (${SOURCE_FROM}).`,
    parameters: obj({
      source: SourceParam,
      repo: RepoParam,
      pullNumber: PullNumberParam,
      event: described(
        oneOf("COMMENT", "APPROVE", "REQUEST_CHANGES"),
        "Review action: COMMENT, APPROVE, or REQUEST_CHANGES.",
      ),
      body: opt(described(str({ max: 65536 }), "Overall review summary in Markdown.")),
      commitId: opt(described(str({ max: 64 }), "Optional head commit SHA being reviewed.")),
      comments: opt(
        described(
          arr(GitHubReviewInlineComment),
          "Optional inline comments attached to specific file paths and line numbers.",
        ),
      ),
    }),
    structuredOutputSchema: GitHubSubmittedReview,
    replay: "unsafe",
    execute: async ({ source, repo, pullNumber, event, body, commitId, comments }, _api, context) =>
      answered(
        await chord(async (ctx) => {
          const access = await getThingWith(GitHubWebhookSource, source, "githubWrite", ctx);
          return access.submitPullRequestReview(
            {
              repo,
              pullNumber,
              event,
              ...(body === undefined ? {} : { body }),
              ...(commitId === undefined ? {} : { commitId }),
              ...(comments === undefined ? {} : { comments }),
            },
            ctx,
          );
        }, context),
      ),
  });
}
