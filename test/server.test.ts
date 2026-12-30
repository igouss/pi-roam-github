import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  contribute,
  BACKGROUND_CONTEXT as ctx,
  defineFacet,
  plugin,
  until,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { Http, OneThing } from "@earendil-works/pi-roam/v1/server";
import {
  kindServer,
  owner as machineOwner,
  person,
  pluginFacet,
  refused,
  testServer,
  thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
  makeTestHttpRequest,
  stagePlugin,
  withEnv as withKitEnv,
} from "@igouss/pi-roam-kit/testing";
import { ingestPathFor } from "igouss-webhooks/contract";
import {
  onWebhookEvent,
  type TypedWebhookEvent,
  WebhookSources,
  WebhookSubscribers,
} from "igouss-webhooks/contract.server";
import {
  GitHubIssuesEvent,
  GitHubPullRequestEvent,
  type GitHubPullRequestPayload,
  type GitHubPushPayload,
  GitHubWebhookSource,
  GitHubWorkflowRunEvent,
  type GitHubWorkflowRunPayload,
} from "../contract.ts";
import { GITHUB_SOURCE_SLUG, githubPlugin } from "../plugin.ts";
import githubServer from "../server.ts";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEBHOOKS_ROOT = resolve(PLUGIN_ROOT, "node_modules", "igouss-webhooks");

const CLEARED_ENV = {
  PI_ROAM_WEBHOOKS_GITHUB_ENABLED: "",
  PI_ROAM_WEBHOOKS_GITHUB_MAX_DELIVERIES: "",
  PI_ROAM_WEBHOOKS_GITHUB_TOKEN: "",
  PI_ROAM_WEBHOOKS_GITHUB_TOKEN_FILE: "",
  PI_ROAM_WEBHOOKS_GITHUB_SECRET: "",
  PI_ROAM_WEBHOOKS_GITHUB_SECRET_FILE: "",
} as const;

const SAMPLE_REPO = {
  id: 101,
  name: "pi-roam-arbiter",
  full_name: "igouss/pi-roam-arbiter",
  private: false,
  default_branch: "main",
  html_url: "https://github.com/igouss/pi-roam-arbiter",
  owner: { login: "igouss" },
};

const SAMPLE_SENDER = {
  id: 7,
  login: "igouss",
  html_url: "https://github.com/igouss",
};

function signGitHub(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

function stageWebhooks(prefix: string) {
  return stagePlugin({
    root: WEBHOOKS_ROOT,
    hoistRoot: PLUGIN_ROOT,
    prefix,
  });
}

describe("GitHub typed events integration with igouss.webhooks", () => {
  it("delivers typed events to WebhookSubscribers and emits native Chord events on GitHubWebhookSource", async () => {
    await withKitEnv(
      {
        ...CLEARED_ENV,
        PI_ROAM_WEBHOOKS_GITHUB_TOKEN: "gh-bearer-tok",
        PI_ROAM_WEBHOOKS_GITHUB_SECRET: "gh-hmac-sec",
      },
      async () => {
        const receivedPrs: TypedWebhookEvent<"github", GitHubPullRequestPayload>[] = [];
        const receivedRuns: TypedWebhookEvent<"github", GitHubWorkflowRunPayload>[] = [];
        const nativePrEvents: GitHubPullRequestPayload[] = [];
        const nativePushEvents: GitHubPushPayload[] = [];

        const consumerPlugin = plugin("test.gh-consumer");
        const consumerFacet = defineFacet((host) => {
          contribute(host, consumerPlugin.id("subs"), (self) => {
            self.contribute(WebhookSubscribers, [
              onWebhookEvent(GitHubPullRequestEvent, {
                name: consumerPlugin.id("pr-opened"),
                match: (pr) => pr.action === "opened" && !pr.pullRequest.draft,
                handle: (ev) => {
                  receivedPrs.push(ev);
                  return Promise.resolve();
                },
              }),
              onWebhookEvent(GitHubWorkflowRunEvent, {
                name: consumerPlugin.id("ci-failed"),
                match: (run) => run.workflowRun.conclusion === "failure",
                handle: (ev) => {
                  receivedRuns.push(ev);
                  return Promise.resolve();
                },
              }),
            ]);
          });
        });

        const stagedWebhooks = await stageWebhooks("pi-roam-webhooks-facet-");
        const webhooksFacet = await pluginFacet(stagedWebhooks.dir, "server", ctx);
        const server = await kindServer(
          { name: githubPlugin.name, root: PLUGIN_ROOT, server: githubServer },
          GitHubWebhookSource,
          ctx,
          [webhooksFacet, { name: consumerPlugin.name, facet: consumerFacet }],
        );

        try {
          const sourcesReg = await server.host.registry(WebhookSources, ctx);
          await until(sourcesReg, (m) => m.has(GITHUB_SOURCE_SLUG), ctx);

          const seeded = await server.host.get(OneThing, { kind: GitHubWebhookSource.name }, ctx);
          const thingId = await until(seeded.thing, (v) => v.length > 0, ctx);
          const ownerPrincipal = await machineOwner(server, ctx);

          await server.holding(ownerPrincipal, server.pi, thingId, async (rawSource, ownerCtx) => {
            const source = withTicks(rawSource, "manage");
            const eventSource = withTicks(rawSource, "events");
            assert.ok(source !== undefined && eventSource !== undefined);

            const prSub = await eventSource.pullRequest.on((ev) => {
              nativePrEvents.push(ev.value);
            }, ownerCtx);
            const pushSub = await eventSource.push.on((ev) => {
              nativePushEvents.push(ev.value);
            }, ownerCtx);

            try {
              const httpReg = await server.host.registry(Http, ownerCtx);
              const path = ingestPathFor(GITHUB_SOURCE_SLUG);
              const match = httpReg.value.route("POST", path);
              assert.ok(match !== undefined && match !== "bad_path");

              const postGitHub = (headers: Record<string, string>, body: unknown) =>
                server.host.root((callCtx) => {
                  const req = makeTestHttpRequest({ method: "POST", path, headers, body });
                  return match.handler(
                    {
                      ...req,
                      params: { source: GITHUB_SOURCE_SLUG },
                      headers: req.headers,
                      query: req.query,
                      json: (limit) => req.json(limit),
                      body: (limit) => req.body(limit),
                    },
                    callCtx,
                  );
                }, ownerCtx);

              const prRes = await postGitHub(
                {
                  authorization: "Bearer gh-bearer-tok",
                  "x-github-event": "pull_request",
                  "x-github-delivery": "gh-pr-1",
                },
                {
                  action: "opened",
                  number: 7,
                  pull_request: {
                    id: 77,
                    number: 7,
                    title: "Typed GitHub events",
                    body: "Clean!",
                    state: "open",
                    draft: false,
                    merged: false,
                    html_url: "https://github.com/igouss/pi-roam-arbiter/pull/7",
                    user: SAMPLE_SENDER,
                    head: { ref: "feat/gh", sha: "aaa", label: "igouss:feat/gh" },
                    base: { ref: "main", sha: "bbb", label: "igouss:main" },
                    labels: [],
                  },
                  repository: SAMPLE_REPO,
                  sender: SAMPLE_SENDER,
                },
              );
              assert.equal(prRes.kind, "json");
              assert.equal(prRes.status, 202);

              await until(
                source.deliveries,
                (list) => list.length === 1 && (list[0]?.outcomes.length ?? 0) === 1,
                ownerCtx,
              );
              assert.equal(receivedPrs.length, 1);
              assert.equal(receivedPrs[0]?.payload.pullRequest.title, "Typed GitHub events");
              assert.equal(receivedPrs[0]?.payload.repository.fullName, "igouss/pi-roam-arbiter");
              assert.equal(receivedRuns.length, 0);
              assert.equal(nativePrEvents.length, 1);
              assert.equal(nativePrEvents[0]?.number, 7);

              const pushWire = {
                ref: "refs/heads/main",
                before: "111",
                after: "222",
                created: false,
                deleted: false,
                forced: false,
                compare: "https://github.com/igouss/pi-roam-arbiter/compare/111...222",
                pusher: { name: "igouss" },
                repository: SAMPLE_REPO,
                sender: SAMPLE_SENDER,
                head_commit: null,
                commits: [],
              };
              const pushRes = await postGitHub(
                {
                  "x-hub-signature-256": signGitHub("gh-hmac-sec", JSON.stringify(pushWire)),
                  "x-github-event": "push",
                  "x-github-delivery": "gh-push-1",
                },
                pushWire,
              );
              assert.equal(pushRes.kind, "json");
              assert.equal(pushRes.status, 202);
              await until(source.deliveries, (list) => list.length === 2, ownerCtx);
              await new Promise((r) => setTimeout(r, 50));
              assert.equal(nativePushEvents.length, 1);
              assert.equal(nativePushEvents[0]?.after, "222");
            } finally {
              await prSub.stop();
              await pushSub.stop();
            }
          });
        } finally {
          await server.close();
          await stagedWebhooks.cleanup();
        }
      },
    );
  });

  it("runs both igouss.webhooks and igouss.github together over live HTTP on testServer", async () => {
    await withKitEnv(CLEARED_ENV, async () => {
      const stagedWebhooks = await stageWebhooks("pi-roam-webhooks-");
      const stagedGitHub = await stagePlugin({
        root: PLUGIN_ROOT,
        prefix: "pi-roam-github-",
      });
      const realServer = await testServer({ plugins: [stagedWebhooks.dir, stagedGitHub.dir] }, ctx);
      try {
        const store = await thingsStore(realServer.host, ctx);
        const vaultOne = await realServer.host.get(OneThing, { kind: FileVaultKind.name }, ctx);
        await until(vaultOne.thing, (id) => id.length > 0, ctx);
        const ghOne = await realServer.host.get(OneThing, { kind: GitHubWebhookSource.name }, ctx);
        const ghId = await until(ghOne.thing, (id) => id.length > 0, ctx);
        const ownerPrincipal = await machineOwner(realServer, ctx);

        await realServer.host.root(
          async (ownerCtx) => {
            const rawSource = await ownerCtx.get(GitHubWebhookSource.contract, {
              workspace: store.pi,
              thing: ghId,
            });
            const source = withTicks(rawSource, "manage");
            assert.ok(source !== undefined);
            await source.configure(
              {
                settings: {
                  enabled: true,
                  maxDeliveries: 50,
                  bearerToken: { kind: "set", value: "live-gh-token" },
                },
              },
              ownerCtx,
            );
            await until(source.settings, (s) => s.hasBearerToken, ownerCtx);
          },
          ctx,
          { principal: ownerPrincipal },
        );

        const url = `http://127.0.0.1:${realServer.port}${ingestPathFor(GITHUB_SOURCE_SLUG)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://github.com",
            authorization: "Bearer live-gh-token",
            "x-github-event": "issues",
            "x-github-delivery": "live-gh-issue-1",
          },
          body: JSON.stringify({
            action: "opened",
            issue: {
              id: 1,
              number: 9,
              title: "Hello typed Pi Roam",
              body: "",
              state: "open",
              html_url: "https://github.com/igouss/pi-roam-arbiter/issues/9",
              user: SAMPLE_SENDER,
              labels: [],
            },
            repository: SAMPLE_REPO,
            sender: SAMPLE_SENDER,
          }),
        });
        assert.equal(res.status, 202);
        const body = (await res.json()) as { ok: boolean; source: string; eventId: string };
        assert.equal(body.ok, true);
        assert.equal(body.source, "github");
        assert.equal(body.eventId, GitHubIssuesEvent.id);
      } finally {
        await realServer.close(ctx);
        await stagedGitHub.cleanup();
        await stagedWebhooks.cleanup();
      }
    });
  });

  it("allows owner to configure signing secret and refuses configure from a non-owner Admin", async () => {
    await withKitEnv(CLEARED_ENV, async () => {
      const stagedWebhooks = await stageWebhooks("pi-roam-webhooks-rbac-");
      const stagedGitHub = await stagePlugin({
        root: PLUGIN_ROOT,
        prefix: "pi-roam-github-rbac-",
      });
      const realServer = await testServer({ plugins: [stagedWebhooks.dir, stagedGitHub.dir] }, ctx);
      try {
        const store = await thingsStore(realServer.host, ctx);
        const vaultOne = await realServer.host.get(OneThing, { kind: FileVaultKind.name }, ctx);
        await until(vaultOne.thing, (id) => id.length > 0, ctx);
        const ghOne = await realServer.host.get(OneThing, { kind: GitHubWebhookSource.name }, ctx);
        const ghId = await until(ghOne.thing, (id) => id.length > 0, ctx);
        const ownerPrincipal = await machineOwner(realServer, ctx);
        const adminPrincipal = await person(
          realServer,
          { name: "Non-owner Admin", in: [store.pi], role: "admin" },
          ctx,
        );

        await realServer.host.root(
          async (ownerCtx) => {
            const rawSource = await ownerCtx.get(GitHubWebhookSource.contract, {
              workspace: store.pi,
              thing: ghId,
            });
            const source = withTicks(rawSource, "manage");
            assert.ok(source !== undefined, "owner must have manage tick");
            const initial = await until(
              source.settings,
              (s) => s.ingestPath === ingestPathFor(GITHUB_SOURCE_SLUG),
              ownerCtx,
            );
            assert.equal(initial.hasBearerToken, false);
            assert.equal(initial.hasSigningSecret, false);

            await source.configure(
              {
                settings: {
                  enabled: true,
                  maxDeliveries: 50,
                  signingSecret: { kind: "set", value: "gh-webhook-secret" },
                },
              },
              ownerCtx,
            );
            await until(source.settings, (s) => s.hasSigningSecret, ownerCtx);
          },
          ctx,
          { principal: ownerPrincipal },
        );

        await realServer.host.root(
          async (adminCtx) => {
            const rawSource = await adminCtx.get(GitHubWebhookSource.contract, {
              workspace: store.pi,
              thing: ghId,
            });
            const readable = withTicks(rawSource, "read");
            assert.ok(readable !== undefined, "non-owner Admin must have read tick");
            const settings = await until(
              readable.settings,
              (s) => s.ingestPath === ingestPathFor(GITHUB_SOURCE_SLUG),
              adminCtx,
            );
            assert.equal(settings.hasSigningSecret, true);
            const subscribers = await until(
              readable.subscribers,
              (list) => Array.isArray(list),
              adminCtx,
            );
            assert.equal(subscribers.length, 0);
            const adminManage = withTicks(rawSource, "manage");
            assert.ok(adminManage !== undefined);
            await refused(
              adminManage.configure(
                {
                  settings: {
                    enabled: true,
                    maxDeliveries: 50,
                    signingSecret: { kind: "set", value: "unauthorized-secret" },
                  },
                },
                adminCtx,
              ),
              "forbidden",
            );
          },
          ctx,
          { principal: adminPrincipal },
        );
      } finally {
        await realServer.close(ctx);
        await stagedGitHub.cleanup();
        await stagedWebhooks.cleanup();
      }
    });
  });
});
