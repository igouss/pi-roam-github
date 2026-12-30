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
  type GitHubCheckSummary,
  GitHubIssueCommentEvent,
  GitHubIssueCommentPayload,
  GitHubIssuesEvent,
  GitHubIssuesPayload,
  GitHubPrBoardSummary,
  type GitHubPrReviewState,
  GitHubPullRequestEvent,
  GitHubPullRequestPayload,
  GitHubPullRequestReviewEvent,
  GitHubPullRequestReviewPayload,
  GitHubPushEvent,
  GitHubPushPayload,
  GitHubReleaseEvent,
  GitHubReleasePayload,
  type GitHubTrackedPullRequest,
  GitHubWebhookSource,
  GitHubWorkflowRunEvent,
  GitHubWorkflowRunPayload,
} from "./contract.ts";
import { createStoreSecretLookup, GitHubApiClient, SecretStoreThing } from "./github-api.ts";
import { messages } from "./messages.ts";
import { GitHubEventBus, GitHubPrBoardStorage } from "./own.server.ts";
import { parseGitHubWebhook, verifyGitHubHmac } from "./parse.ts";
import { GITHUB_SOURCE_SLUG, githubPlugin } from "./plugin.ts";

const POLICY_FIELDS = {
  enabled: bool(),
  maxDeliveries: int({ min: 10, max: 500 }),
};

const MAX_TRACKED_PRS = 150;

const PrBoardDoc = githubPlugin.document("pr-board", {
  schema: GitHubPrBoardSummary,
  version: 1,
  persist: true,
  checkpointWhen: () => true,
  initial: (): GitHubPrBoardSummary => ({
    syncedAt: null,
    repos: [],
    pullRequests: [],
  }),
});

function prKey(repo: string, number: number): string {
  return `${repo.toLowerCase()}#${String(number)}`;
}

function aggregateCiState(
  checks: readonly GitHubCheckSummary[],
): GitHubTrackedPullRequest["ciState"] {
  if (checks.length === 0) return "unknown";
  if (checks.some((c) => c.status === "failure")) return "failure";
  if (checks.some((c) => c.status === "pending")) return "pending";
  if (checks.some((c) => c.status === "success")) return "success";
  return "unknown";
}

function normalizeReviewState(raw: string): GitHubPrReviewState {
  const lower = raw.toLowerCase();
  if (lower === "approved") return "approved";
  if (lower === "changes_requested") return "changes_requested";
  if (lower === "commented") return "commented";
  return "pending";
}

function sortTrackedPrs(prs: GitHubTrackedPullRequest[]): GitHubTrackedPullRequest[] {
  return prs
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === "open" ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    })
    .slice(0, MAX_TRACKED_PRS);
}

function mergeRepoList(existing: readonly string[], extra: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const r of [...existing, ...extra]) {
    const trimmed = r.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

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
  host.serve(GitHubPrBoardStorage, (_params, self) => {
    const doc = self.document(PrBoardDoc);
    const snapshot = self.derive([doc], ([value]) => value);

    return {
      snapshot,
      replaceSynced: async ({ syncedAt, repos, pullRequests }, ctx) => {
        await doc.change((draft) => {
          const existingByKey = new Map(draft.pullRequests.map((pr) => [pr.key, pr]));
          const mergedByKey = new Map<string, GitHubTrackedPullRequest>();

          // Preserve PRs from repos outside this sync batch (e.g. webhook-seen repos)
          const syncedRepoSet = new Set(repos.map((r) => r.toLowerCase()));
          for (const prev of draft.pullRequests) {
            if (!syncedRepoSet.has(prev.repo.toLowerCase())) {
              mergedByKey.set(prev.key, prev);
            }
          }

          for (const incoming of pullRequests) {
            const prev = existingByKey.get(incoming.key);
            mergedByKey.set(incoming.key, {
              ...incoming,
              // Preserve webhook-observed reviewState when sync doesn't have review history
              reviewState:
                incoming.reviewState === "pending" && prev !== undefined && prev.headSha === incoming.headSha
                  ? prev.reviewState
                  : incoming.reviewState,
            });
          }

          draft.syncedAt = syncedAt;
          draft.repos = mergeRepoList(
            [],
            [...mergedByKey.values()].map((p) => p.repo),
          );
          draft.pullRequests = sortTrackedPrs([...mergedByKey.values()]);
        }, ctx);
        return doc.value;
      },
      upsertFromPullRequestEvent: async (payload, ctx) => {
        const repo = payload.repository.fullName;
        const pr = payload.pullRequest;
        const key = prKey(repo, pr.number);
        const now = Date.now();
        await doc.change((draft) => {
          const idx = draft.pullRequests.findIndex((item) => item.key === key);
          const prev = idx >= 0 ? draft.pullRequests[idx] : undefined;
          const sameHead = prev !== undefined && prev.headSha === pr.head.sha;
          const updated: GitHubTrackedPullRequest = {
            key,
            repo,
            number: pr.number,
            title: pr.title.slice(0, 500),
            state: pr.state,
            draft: pr.draft,
            merged: pr.merged,
            htmlUrl: pr.htmlUrl,
            authorLogin: pr.authorLogin,
            headRef: pr.head.ref,
            headSha: pr.head.sha,
            baseRef: pr.base.ref,
            labels: pr.labels,
            reviewState: sameHead && prev !== undefined ? prev.reviewState : "pending",
            ciState: sameHead && prev !== undefined ? prev.ciState : "unknown",
            checks: sameHead && prev !== undefined ? prev.checks : [],
            updatedAt: now,
          };
          if (idx >= 0) {
            draft.pullRequests[idx] = updated;
          } else {
            draft.pullRequests.unshift(updated);
          }
          draft.repos = mergeRepoList(draft.repos, [repo]);
          draft.pullRequests = sortTrackedPrs(draft.pullRequests);
        }, ctx);
        return null;
      },
      applyReviewEvent: async (payload, ctx) => {
        const repo = payload.repository.fullName;
        const key = prKey(repo, payload.pullRequestNumber);
        const nextState = normalizeReviewState(payload.review.state);
        await doc.change((draft) => {
          const found = draft.pullRequests.find((item) => item.key === key);
          if (found === undefined) return;
          found.reviewState = nextState;
          found.updatedAt = Date.now();
          draft.pullRequests = sortTrackedPrs(draft.pullRequests);
        }, ctx);
        return null;
      },
      applyCheckUpdate: async ({ repo, headSha, check }, ctx) => {
        const repoLower = repo.toLowerCase();
        await doc.change((draft) => {
          let changed = false;
          for (const pr of draft.pullRequests) {
            if (pr.repo.toLowerCase() !== repoLower || pr.headSha !== headSha) {
              continue;
            }
            const idx = pr.checks.findIndex((c) => c.name === check.name);
            if (idx >= 0) {
              pr.checks[idx] = check;
            } else {
              pr.checks.push(check);
            }
            pr.ciState = aggregateCiState(pr.checks);
            pr.updatedAt = Date.now();
            changed = true;
          }
          if (changed) {
            draft.pullRequests = sortTrackedPrs(draft.pullRequests);
          }
        }, ctx);
        return null;
      },
    };
  });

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
    const prBoard = self.get(GitHubPrBoardStorage, {});
    self.contribute(WebhookSources, [
      {
        source: GITHUB_SOURCE_SLUG,
        title: "GitHub",
        verify: verifyGitHubHmac,
        parse: parseGitHubWebhook,
        onAccepted: async (ev, ctx) => {
          await bus.publish({ eventId: ev.eventId, payloadJson: JSON.stringify(ev.payload) }, ctx);
          if (
            ev.eventId === GitHubPullRequestEvent.id &&
            checkValue(GitHubPullRequestPayload, ev.payload) === undefined
          ) {
            await prBoard
              .upsertFromPullRequestEvent(ev.payload as GitHubPullRequestPayload, ctx)
              .catch(() => undefined);
          } else if (
            ev.eventId === GitHubPullRequestReviewEvent.id &&
            checkValue(GitHubPullRequestReviewPayload, ev.payload) === undefined
          ) {
            await prBoard
              .applyReviewEvent(ev.payload as GitHubPullRequestReviewPayload, ctx)
              .catch(() => undefined);
          } else if (
            ev.eventId === GitHubCheckRunEvent.id &&
            checkValue(GitHubCheckRunPayload, ev.payload) === undefined
          ) {
            const p = ev.payload as GitHubCheckRunPayload;
            const status: GitHubCheckSummary["status"] =
              p.checkRun.status !== "completed"
                ? "pending"
                : p.checkRun.conclusion === "success"
                  ? "success"
                  : p.checkRun.conclusion === "failure" || p.checkRun.conclusion === "timed_out"
                    ? "failure"
                    : "neutral";
            await prBoard
              .applyCheckUpdate(
                {
                  repo: p.repository.fullName,
                  headSha: p.checkRun.headSha,
                  check: {
                    name: p.checkRun.name,
                    status,
                    description: p.checkRun.conclusion ?? p.checkRun.status,
                    targetUrl: p.checkRun.htmlUrl || null,
                  },
                },
                ctx,
              )
              .catch(() => undefined);
          } else if (
            ev.eventId === GitHubWorkflowRunEvent.id &&
            checkValue(GitHubWorkflowRunPayload, ev.payload) === undefined
          ) {
            const p = ev.payload as GitHubWorkflowRunPayload;
            const status: GitHubCheckSummary["status"] =
              p.workflowRun.status !== "completed"
                ? "pending"
                : p.workflowRun.conclusion === "success"
                  ? "success"
                  : p.workflowRun.conclusion === "failure" || p.workflowRun.conclusion === "timed_out"
                    ? "failure"
                    : "neutral";
            await prBoard
              .applyCheckUpdate(
                {
                  repo: p.repository.fullName,
                  headSha: p.workflowRun.headSha,
                  check: {
                    name: p.workflowRun.name,
                    status,
                    description: p.workflowRun.conclusion ?? p.workflowRun.status,
                    targetUrl: p.workflowRun.htmlUrl || null,
                  },
                },
                ctx,
              )
              .catch(() => undefined);
          }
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
      listAccessibleRepos: ({ limit }, ctx) => apiClient.listAccessibleRepos(ctx, limit),
      listRepositoryPullRequests: ({ repo, state, limit }, ctx) =>
        apiClient.listRepositoryPullRequests(repo, ctx, {
          ...(state === undefined ? {} : { state }),
          ...(limit === undefined ? {} : { limit }),
        }),
      getCommitChecks: ({ repo, sha }, ctx) => apiClient.getCommitChecks(repo, sha, ctx),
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
      const prBoard = self.get(GitHubPrBoardStorage, {});
      const subsReg = self.registry(WebhookSubscribers);
      const subscribers = self.derive([subsReg], ([table]) => subscribersForGitHub(table));
      const person = caller.kind === "person" ? caller.person : undefined;

      return {
        settings: () => runtime.settings,
        subscribers: () => subscribers,
        deliveries: () => runtime.deliveries,
        lastDeliveryAt: () => runtime.lastDeliveryAt,
        pullRequests: () => prBoard.snapshot,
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
        syncPullRequests: async ({ repos }, ctx) => {
          const targetRepos =
            repos !== undefined && repos.length > 0
              ? repos
              : await client.listAccessibleRepos({ limit: 40 }, ctx);
          const now = Date.now();
          const tracked: GitHubTrackedPullRequest[] = [];

          const BATCH_SIZE = 6;
          for (let i = 0; i < targetRepos.length; i += BATCH_SIZE) {
            const batch = targetRepos.slice(i, i + BATCH_SIZE);
            const batchResults = await Promise.all(
              batch.map(async (repo) => {
                let prs: Awaited<ReturnType<typeof client.listRepositoryPullRequests>>;
                try {
                  prs = await client.listRepositoryPullRequests(
                    { repo, state: "all", limit: 10 },
                    ctx,
                  );
                } catch {
                  return [];
                }
                const repoTracked: GitHubTrackedPullRequest[] = [];
                for (const pr of prs) {
                  let ciState: GitHubTrackedPullRequest["ciState"] = "unknown";
                  let checks: GitHubCheckSummary[] = [];
                  if (pr.state === "open" && pr.head.sha.length > 0) {
                    try {
                      const res = await client.getCommitChecks({ repo, sha: pr.head.sha }, ctx);
                      ciState = res.ciState;
                      checks = res.checks;
                    } catch {
                      // Best-effort check lookup per PR
                    }
                  }
                  repoTracked.push({
                    key: prKey(repo, pr.number),
                    repo,
                    number: pr.number,
                    title: pr.title.slice(0, 500),
                    state: pr.state,
                    draft: pr.draft,
                    merged: pr.merged,
                    htmlUrl: pr.htmlUrl,
                    authorLogin: pr.authorLogin,
                    headRef: pr.head.ref,
                    headSha: pr.head.sha,
                    baseRef: pr.base.ref,
                    labels: pr.labels,
                    reviewState: "pending",
                    ciState,
                    checks,
                    updatedAt: now,
                  });
                }
                return repoTracked;
              }),
            );
            for (const items of batchResults) {
              tracked.push(...items);
            }
          }

          return prBoard.replaceSynced({ syncedAt: now, repos: targetRepos, pullRequests: tracked }, ctx);
        },
        getCommitChecks: (args, ctx) => client.getCommitChecks(args, ctx),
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
