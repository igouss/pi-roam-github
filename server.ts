import {
  bool,
  checkValue,
  contribute,
  defineFacet,
  int,
  invalid,
  type TableItem,
} from "@earendil-works/pi-roam/v1";
import { ThingKinds, thingServer } from "@earendil-works/pi-roam/v1/server";
import { createPolicyValue, requireOwner } from "@igouss/pi-roam-kit/server/config";
import type { RegisteredSubscriberInfo } from "igouss-webhooks/contract";
import {
  WebhookSourceRuntime,
  WebhookSources,
  WebhookSubscribers,
  type WebhookSubscription,
} from "igouss-webhooks/contract.server";
import { GitHubClient } from "./contract.server.ts";
import {
  GitHubCheckRunEvent,
  GitHubCheckRunPayload,
  GitHubIssueCommentEvent,
  GitHubIssueCommentPayload,
  GitHubIssuesEvent,
  GitHubIssuesPayload,
  GitHubPullRequestEvent,
  GitHubPullRequestPayload,
  GitHubPullRequestReviewEvent,
  GitHubPullRequestReviewPayload,
  GitHubPushEvent,
  GitHubPushPayload,
  GitHubReleaseEvent,
  GitHubReleasePayload,
  GitHubWebhookSource,
  GitHubWorkflowRunEvent,
  GitHubWorkflowRunPayload,
} from "./contract.ts";
import { createStoreSecretLookup, GitHubApiClient, SecretStoreThing } from "./github-api.ts";
import { messages } from "./messages.ts";
import { GitHubEventBus } from "./own.server.ts";
import { parseGitHubWebhook, verifyGitHubHmac } from "./parse.ts";
import { GITHUB_SOURCE_SLUG, githubPlugin } from "./plugin.ts";

const POLICY_FIELDS = {
  enabled: bool(),
  maxDeliveries: int({ min: 10, max: 500 }),
};

function subscribersForGitHub(
  table: ReadonlyMap<string, TableItem<WebhookSubscription>>,
): RegisteredSubscriberInfo[] {
  const infos: RegisteredSubscriberInfo[] = [];
  for (const item of table.values()) {
    if (item.value.source !== null && item.value.source !== GITHUB_SOURCE_SLUG) {
      continue;
    }
    infos.push({
      name: item.value.name,
      plugin: item.plugin,
      eventId: item.value.eventId,
      eventLabel: item.value.eventLabel,
    });
  }
  infos.sort((a, b) => a.name.localeCompare(b.name));
  return infos;
}

export default defineFacet((host) => {
  host.serve(GitHubEventBus, (_params, self) => {
    const push = self.events<GitHubPushPayload>();
    const pullRequest = self.events<GitHubPullRequestPayload>();
    const pullRequestReview = self.events<GitHubPullRequestReviewPayload>();
    const issues = self.events<GitHubIssuesPayload>();
    const issueComment = self.events<GitHubIssueCommentPayload>();
    const workflowRun = self.events<GitHubWorkflowRunPayload>();
    const checkRun = self.events<GitHubCheckRunPayload>();
    const releaseEvent = self.events<GitHubReleasePayload>();

    const emitters: ReadonlyMap<string, (payload: unknown) => void> = new Map([
      [
        GitHubPushEvent.id,
        (p) => {
          if (checkValue(GitHubPushPayload, p) === undefined) {
            push.emit(p as GitHubPushPayload);
          }
        },
      ],
      [
        GitHubPullRequestEvent.id,
        (p) => {
          if (checkValue(GitHubPullRequestPayload, p) === undefined) {
            pullRequest.emit(p as GitHubPullRequestPayload);
          }
        },
      ],
      [
        GitHubPullRequestReviewEvent.id,
        (p) => {
          if (checkValue(GitHubPullRequestReviewPayload, p) === undefined) {
            pullRequestReview.emit(p as GitHubPullRequestReviewPayload);
          }
        },
      ],
      [
        GitHubIssuesEvent.id,
        (p) => {
          if (checkValue(GitHubIssuesPayload, p) === undefined) {
            issues.emit(p as GitHubIssuesPayload);
          }
        },
      ],
      [
        GitHubIssueCommentEvent.id,
        (p) => {
          if (checkValue(GitHubIssueCommentPayload, p) === undefined) {
            issueComment.emit(p as GitHubIssueCommentPayload);
          }
        },
      ],
      [
        GitHubWorkflowRunEvent.id,
        (p) => {
          if (checkValue(GitHubWorkflowRunPayload, p) === undefined) {
            workflowRun.emit(p as GitHubWorkflowRunPayload);
          }
        },
      ],
      [
        GitHubCheckRunEvent.id,
        (p) => {
          if (checkValue(GitHubCheckRunPayload, p) === undefined) {
            checkRun.emit(p as GitHubCheckRunPayload);
          }
        },
      ],
      [
        GitHubReleaseEvent.id,
        (p) => {
          if (checkValue(GitHubReleasePayload, p) === undefined) {
            releaseEvent.emit(p as GitHubReleasePayload);
          }
        },
      ],
    ]);

    return {
      push,
      pullRequest,
      pullRequestReview,
      issues,
      issueComment,
      workflowRun,
      checkRun,
      releaseEvent,
      publish: ({ eventId, payloadJson }) => {
        const emit = emitters.get(eventId);
        if (emit !== undefined) {
          emit(JSON.parse(payloadJson) as unknown);
        }
        return Promise.resolve(null);
      },
    };
  });

  contribute(host, githubPlugin.id("webhook-source"), (self) => {
    const bus = self.get(GitHubEventBus, {});
    self.contribute(WebhookSources, [
      {
        source: GITHUB_SOURCE_SLUG,
        title: "GitHub",
        verify: verifyGitHubHmac,
        parse: parseGitHubWebhook,
        onAccepted: async (ev, ctx) => {
          await bus.publish({ eventId: ev.eventId, payloadJson: JSON.stringify(ev.payload) }, ctx);
        },
      },
    ]);
  });

  host.serve(GitHubClient, (_params, self) => {
    const kindsReg = self.registry(ThingKinds);
    const apiClient = new GitHubApiClient({
      secrets: createStoreSecretLookup(() => kindsReg.value.has(SecretStoreThing.name)),
    });

    return {
      authStatus: (_args, ctx) => apiClient.authStatus(ctx),
      getFileContent: ({ repo, ref, path }, ctx) => apiClient.getFileContent(repo, ref, path, ctx),
      getPullRequest: ({ repo, pullNumber }, ctx) => apiClient.getPullRequest(repo, pullNumber, ctx),
      getPullRequestDiff: ({ repo, pullNumber, maxChars }, ctx) =>
        apiClient.getPullRequestDiff(repo, pullNumber, ctx, maxChars),
      listPullRequestFiles: ({ repo, pullNumber }, ctx) =>
        apiClient.listPullRequestFiles(repo, pullNumber, ctx),
      listPullRequestComments: ({ repo, pullNumber }, ctx) =>
        apiClient.listPullRequestComments(repo, pullNumber, ctx),
      commentOnPullRequest: ({ repo, pullNumber, body }, ctx) =>
        apiClient.commentOnPullRequest(repo, pullNumber, body, ctx),
      submitPullRequestReview: (args, ctx) => apiClient.submitPullRequestReview(args, ctx),
      setCommitStatus: (args, ctx) => apiClient.setCommitStatus(args, ctx),
    };
  });

  thingServer(host, GitHubWebhookSource, {
    implement: ({ thing, caller, self }) => {
      const runtime = self.get(WebhookSourceRuntime, { source: GITHUB_SOURCE_SLUG });
      const bus = self.get(GitHubEventBus, {});
      const client = self.get(GitHubClient, {});
      const subsReg = self.registry(WebhookSubscribers);
      const subscribers = self.derive([subsReg], ([table]) => subscribersForGitHub(table));
      const person = caller.kind === "person" ? caller.person : undefined;

      return {
        settings: () => runtime.settings,
        subscribers: () => subscribers,
        deliveries: () => runtime.deliveries,
        lastDeliveryAt: () => runtime.lastDeliveryAt,
        received: () => runtime.received,
        push: () => bus.push,
        pullRequest: () => bus.pullRequest,
        pullRequestReview: () => bus.pullRequestReview,
        issues: () => bus.issues,
        issueComment: () => bus.issueComment,
        workflowRun: () => bus.workflowRun,
        checkRun: () => bus.checkRun,
        releaseEvent: () => bus.releaseEvent,
        configure: async ({ settings }, ctx) => {
          await requireOwner(person, "igouss.github", messages.message("ownerOnly"), ctx);
          return runtime.configure({ thing, title: "GitHub", settings }, ctx);
        },
        listDeliveries: async (args, ctx) => runtime.listDeliveries(args, ctx),
        getDelivery: async ({ id }, ctx) => {
          const detail = await runtime.getDelivery({ id }, ctx);
          if (detail === null) {
            throw invalid("args", `igouss.github: delivery ${id} not found`, {
              message: messages.message("deliveryNotFound", id),
            });
          }
          return detail;
        },
        replay: async ({ id }, ctx) => runtime.replay({ id }, ctx),
        apiStatus: (args, ctx) => client.authStatus(args, ctx),
        getPullRequest: (args, ctx) => client.getPullRequest(args, ctx),
        listPullRequestFiles: (args, ctx) => client.listPullRequestFiles(args, ctx),
        listPullRequestComments: (args, ctx) => client.listPullRequestComments(args, ctx),
        commentOnPullRequest: (args, ctx) => client.commentOnPullRequest(args, ctx),
        submitPullRequestReview: (args, ctx) => client.submitPullRequestReview(args, ctx),
      };
    },
    policy: {
      value: createPolicyValue({
        fields: POLICY_FIELDS,
        read: async (_thing, ctx) => {
          const current = (await ctx.get(WebhookSourceRuntime, { source: GITHUB_SOURCE_SLUG }))
            .settings.value;
          return {
            enabled: current.enabled,
            maxDeliveries: current.maxDeliveries,
          };
        },
        apply: async (_thing, values, ctx) => {
          const runtime = await ctx.get(WebhookSourceRuntime, { source: GITHUB_SOURCE_SLUG });
          const current = runtime.settings.value;
          await runtime.applyPolicy(
            {
              enabled: values.enabled ?? current.enabled,
              maxDeliveries: values.maxDeliveries ?? current.maxDeliveries,
            },
            ctx,
          );
        },
      }),
      lock: { withholds: [] },
    },
  });
});
