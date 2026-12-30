import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  GitHubCheckRunEvent,
  GitHubIssueCommentEvent,
  GitHubIssuesEvent,
  GitHubOtherEvent,
  GitHubPullRequestEvent,
  GitHubPullRequestReviewEvent,
  GitHubPushEvent,
  GitHubReleaseEvent,
  GitHubWorkflowRunEvent,
} from "../contract.ts";
import { parseGitHubWebhook, verifyGitHubHmac } from "../parse.ts";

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

function parseEvent(eventName: string, body: Record<string, unknown>, delivery = "d-1") {
  const rawBody = Buffer.from(JSON.stringify(body), "utf8");
  return parseGitHubWebhook({
    rawBody,
    headers: new Headers({
      "x-github-event": eventName,
      "x-github-delivery": delivery,
    }),
  });
}

describe("parseGitHubWebhook anti-corruption layer", () => {
  it("verifies X-Hub-Signature-256 and ignores ping", () => {
    const body = '{"zen":"keep it simple"}';
    const raw = Buffer.from(body, "utf8");
    assert.equal(
      verifyGitHubHmac({
        rawBody: raw,
        headers: new Headers({ "x-hub-signature-256": signGitHub("sec", body) }),
        secret: "sec",
      }),
      true,
    );
    assert.equal(
      verifyGitHubHmac({
        rawBody: raw,
        headers: new Headers({ "x-hub-signature-256": signGitHub("wrong", body) }),
        secret: "sec",
      }),
      false,
    );
    assert.deepEqual(parseEvent("ping", { zen: "ok" }), { kind: "ignored", reason: "ping" });
  });

  it("parses all 8 modeled GitHub event types and validates their Chord schemas", () => {
    const cases: readonly {
      readonly wire: string;
      readonly expectedId: string;
      readonly body: Record<string, unknown>;
    }[] = [
      {
        wire: "push",
        expectedId: GitHubPushEvent.id,
        body: {
          ref: "refs/heads/main",
          before: "0000",
          after: "abcd",
          created: false,
          deleted: false,
          forced: false,
          compare: "https://github.com/igouss/pi-roam-arbiter/compare/0000...abcd",
          pusher: { name: "igouss" },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
          head_commit: {
            id: "abcd",
            message: "feat: typed events",
            url: "https://github.com/igouss/pi-roam-arbiter/commit/abcd",
            author: { name: "igouss" },
            timestamp: "2026-12-30T00:00:00Z",
          },
          commits: [],
        },
      },
      {
        wire: "pull_request",
        expectedId: GitHubPullRequestEvent.id,
        body: {
          action: "opened",
          number: 42,
          pull_request: {
            id: 420,
            number: 42,
            title: "Add typed events",
            body: "No more strings",
            state: "open",
            draft: false,
            merged: false,
            html_url: "https://github.com/igouss/pi-roam-arbiter/pull/42",
            user: SAMPLE_SENDER,
            head: { ref: "feat/typed", sha: "111", label: "igouss:feat/typed" },
            base: { ref: "main", sha: "000", label: "igouss:main" },
            labels: [{ name: "enhancement", color: "0e8a16" }],
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "pull_request_review",
        expectedId: GitHubPullRequestReviewEvent.id,
        body: {
          action: "submitted",
          review: {
            id: 99,
            state: "approved",
            body: "LGTM",
            html_url: "https://github.com/igouss/pi-roam-arbiter/pull/42#pullrequestreview-99",
            commit_id: "111",
            user: SAMPLE_SENDER,
          },
          pull_request: {
            number: 42,
            title: "Add typed events",
            html_url: "https://github.com/igouss/pi-roam-arbiter/pull/42",
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "issues",
        expectedId: GitHubIssuesEvent.id,
        body: {
          action: "opened",
          issue: {
            id: 500,
            number: 12,
            title: "Bug report",
            body: "Details",
            state: "open",
            html_url: "https://github.com/igouss/pi-roam-arbiter/issues/12",
            user: SAMPLE_SENDER,
            labels: [],
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "issue_comment",
        expectedId: GitHubIssueCommentEvent.id,
        body: {
          action: "created",
          issue: { number: 12, title: "Bug report", pull_request: {} },
          comment: {
            id: 700,
            body: "Ship it",
            html_url: "https://github.com/igouss/pi-roam-arbiter/issues/12#issuecomment-700",
            user: SAMPLE_SENDER,
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "workflow_run",
        expectedId: GitHubWorkflowRunEvent.id,
        body: {
          action: "completed",
          workflow_run: {
            id: 800,
            name: "CI",
            event: "push",
            status: "completed",
            conclusion: "failure",
            head_branch: "main",
            head_sha: "abcd",
            run_number: 15,
            html_url: "https://github.com/igouss/pi-roam-arbiter/actions/runs/800",
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "check_run",
        expectedId: GitHubCheckRunEvent.id,
        body: {
          action: "completed",
          check_run: {
            id: 900,
            name: "lint",
            status: "completed",
            conclusion: "success",
            head_sha: "abcd",
            html_url: "https://github.com/igouss/pi-roam-arbiter/runs/900",
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "release",
        expectedId: GitHubReleaseEvent.id,
        body: {
          action: "published",
          release: {
            id: 1000,
            tag_name: "v1.0.0",
            name: "v1.0.0",
            body: "Release notes",
            draft: false,
            prerelease: false,
            html_url: "https://github.com/igouss/pi-roam-arbiter/releases/tag/v1.0.0",
          },
          repository: SAMPLE_REPO,
          sender: SAMPLE_SENDER,
        },
      },
      {
        wire: "star",
        expectedId: GitHubOtherEvent.id,
        body: { action: "created", repository: SAMPLE_REPO, sender: SAMPLE_SENDER },
      },
    ];

    for (const c of cases) {
      const parsed = parseEvent(c.wire, c.body);
      assert.equal(parsed.kind, "event", `expected event for ${c.wire}`);
      assert.equal(parsed.eventId, c.expectedId);
      assert.equal(parsed.validate(), undefined, `schema validation failed for ${c.wire}`);
    }
  });
});
