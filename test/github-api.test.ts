import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { type Context, BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { GitHubApiClient, type SecretLookup, signGitHubAppJwt } from "../github-api.ts";

describe("GitHubApiClient & RS256 App JWT", () => {
  it("signs verifiable RS256 GitHub App JWTs", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    const jwt = signGitHubAppJwt("6462006", privateKey, 1_700_000_000);
    const parts = jwt.split(".");
    assert.equal(parts.length, 3);

    const header = JSON.parse(Buffer.from(parts[0] ?? "", "base64url").toString("utf8")) as {
      alg: string;
      typ: string;
    };
    const payload = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8")) as {
      iss: string;
      iat: number;
      exp: number;
    };
    assert.deepEqual(header, { alg: "RS256", typ: "JWT" });
    assert.equal(payload.iss, "6462006");
    assert.equal(payload.iat, 1_699_999_940);
    assert.equal(payload.exp, 1_700_000_300);

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${parts[0] ?? ""}.${parts[1] ?? ""}`);
    verifier.end();
    assert.equal(verifier.verify(publicKey, Buffer.from(parts[2] ?? "", "base64url")), true);
  });

  it("mints and caches GitHub App installation tokens and calls PR read/comment/review APIs", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    const store = new Map<string, string>([
      ["system:github/app-id", "6462006"],
      ["system:github/app-slug", "pi-roam-igouss"],
      ["system:github/installation-id", "199312118"],
      ["system:github/private-key", privateKey],
    ]);
    const secrets: SecretLookup<Context> = {
      read: (ns, key) => Promise.resolve(store.get(`${ns}:${key}`) ?? null),
    };

    const calls: { url: string; method: string; auth: string; body?: string }[] = [];
    let tokenMintCount = 0;

    const routes = new Map<string, () => Response>([
      [
        "/app/installations/199312118/access_tokens",
        () => {
          tokenMintCount += 1;
          return new Response(
            JSON.stringify({
              token: "ghs_minted_install_tok",
              expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            }),
            { status: 201 },
          );
        },
      ],
      [
        "/repos/igouss/demo/pulls/7",
        () =>
          new Response(
            JSON.stringify({
              id: 700,
              number: 7,
              title: "Add typed secrets",
              body: "Details",
              state: "open",
              draft: false,
              merged: false,
              html_url: "https://github.com/igouss/demo/pull/7",
              user: { login: "igouss" },
              head: { ref: "feat/secrets", sha: "abc123", label: "igouss:feat/secrets" },
              base: { ref: "main", sha: "def456", label: "igouss:main" },
              labels: [{ name: "review", color: "00ff00" }],
            }),
            { status: 200 },
          ),
      ],
      [
        "/repos/igouss/demo/issues/7/comments",
        () =>
          new Response(
            JSON.stringify({
              id: 901,
              html_url: "https://github.com/igouss/demo/pull/7#issuecomment-901",
              user: { login: "pi-roam-igouss[bot]" },
            }),
            { status: 201 },
          ),
      ],
      [
        "/repos/igouss/demo/pulls/7/reviews",
        () =>
          new Response(
            JSON.stringify({
              id: 902,
              state: "APPROVED",
              html_url: "https://github.com/igouss/demo/pull/7#pullrequestreview-902",
              user: { login: "pi-roam-igouss[bot]" },
            }),
            { status: 200 },
          ),
      ],
    ]);

    const mockFetch: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      calls.push({
        url: url.pathname,
        method: init?.method ?? "GET",
        auth: headers.get("authorization") ?? "",
      });
      const handler = routes.get(url.pathname);
      return Promise.resolve(handler ? handler() : new Response("not found", { status: 404 }));
    };

    const client = new GitHubApiClient({ secrets, fetchFn: mockFetch });
    const status = await client.authStatus(ctx);
    assert.deepEqual(status, { configured: true, mode: "app", appSlug: "pi-roam-igouss" });

    const pr = await client.getPullRequest("igouss/demo", 7, ctx);
    assert.equal(pr.title, "Add typed secrets");
    assert.equal(pr.head.sha, "abc123");

    const comment = await client.commentOnPullRequest("igouss/demo", 7, "Looks great!", ctx);
    assert.equal(comment.authorLogin, "pi-roam-igouss[bot]");

    const review = await client.submitPullRequestReview(
      {
        repo: "igouss/demo",
        pullNumber: 7,
        event: "APPROVE",
        body: "LGTM",
        comments: [{ path: "src/app.ts", line: 12, body: "Nice cleanup" }],
      },
      ctx,
    );
    assert.equal(review.state, "APPROVED");
    assert.equal(review.authorLogin, "pi-roam-igouss[bot]");
    // Cached token was reused across all 3 API calls (only 1 mint call!)
    assert.equal(tokenMintCount, 1);
    assert.ok(calls.slice(1).every((c) => c.auth === "Bearer ghs_minted_install_tok"));
  });

  it("supports getFileContent, getPullRequestDiff, setCommitStatus, and 422 fallback to COMMENT", async () => {
    const store = new Map<string, string>([["system:github/token", "ghp_test_token"]]);
    const secrets: SecretLookup<Context> = {
      read: (ns, key) => Promise.resolve(store.get(`${ns}:${key}`) ?? null),
    };

    const reviewEvents: string[] = [];
    let statusBody: Record<string, unknown> | undefined;

    const mockFetch: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);

      if (url.pathname === "/repos/igouss/demo/contents/ARCHITECTURE.md") {
        if (url.searchParams.get("ref") === "missing") {
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              type: "file",
              path: "ARCHITECTURE.md",
              sha: "blobsha1",
              encoding: "base64",
              content: Buffer.from("# Arch\nKeep core pure.\n", "utf8").toString("base64"),
            }),
            { status: 200 },
          ),
        );
      }

      if (
        url.pathname === "/repos/igouss/demo/pulls/9" &&
        headers.get("accept") === "application/vnd.github.v3.diff"
      ) {
        return Promise.resolve(
          new Response("diff --git a/a.ts b/a.ts\n" + "+x\n".repeat(100), { status: 200 }),
        );
      }

      if (url.pathname === "/repos/igouss/demo/statuses/deadbeef") {
        statusBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 55,
              state: statusBody.state,
              context: statusBody.context,
              description: statusBody.description,
              target_url: statusBody.target_url ?? null,
            }),
            { status: 201 },
          ),
        );
      }

      if (url.pathname === "/repos/igouss/demo/pulls/9/reviews") {
        const parsed = JSON.parse(String(init?.body)) as { event: string };
        reviewEvents.push(parsed.event);
        if (parsed.event === "REQUEST_CHANGES") {
          return Promise.resolve(new Response("Cannot request changes on own PR", { status: 422 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 909,
              state: "COMMENTED",
              html_url: "https://github.com/igouss/demo/pull/9#pullrequestreview-909",
              user: { login: "igouss" },
            }),
            { status: 200 },
          ),
        );
      }

      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const client = new GitHubApiClient({ secrets, fetchFn: mockFetch });

    const file = await client.getFileContent("igouss/demo", "main", "ARCHITECTURE.md", ctx);
    assert.deepEqual(file, {
      path: "ARCHITECTURE.md",
      sha: "blobsha1",
      content: "# Arch\nKeep core pure.\n",
    });

    const missing = await client.getFileContent("igouss/demo", "missing", "ARCHITECTURE.md", ctx);
    assert.equal(missing, null);

    const diffRes = await client.getPullRequestDiff("igouss/demo", 9, ctx, 120);
    assert.equal(diffRes.truncated, true);
    assert.match(diffRes.diff, /diff truncated/);

    const status = await client.setCommitStatus(
      {
        repo: "igouss/demo",
        sha: "deadbeef",
        state: "success",
        context: "pi-roam/architecture-review",
        description: "Conforms to ARCHITECTURE.md",
        targetUrl: "https://github.com/igouss/demo/pull/9#pullrequestreview-909",
      },
      ctx,
    );
    assert.equal(status.id, 55);
    assert.equal(status.state, "success");
    assert.equal(statusBody?.context, "pi-roam/architecture-review");

    const review = await client.submitPullRequestReview(
      {
        repo: "igouss/demo",
        pullNumber: 9,
        event: "REQUEST_CHANGES",
        body: "Violates layer boundary",
        commitId: "deadbeef",
        comments: [{ path: "src/app.ts", line: 5, body: "Do not import server from web" }],
        fallbackToCommentOn422: true,
      },
      ctx,
    );
    assert.deepEqual(reviewEvents, ["REQUEST_CHANGES", "COMMENT"]);
    assert.equal(review.state, "COMMENTED");
  });

  it("lists accessible repos, repository PRs, and combined commit checks (statuses + check runs)", async () => {
    const store = new Map<string, string>([["system:github/token", "ghp_test_token"]]);
    const secrets: SecretLookup<Context> = {
      read: (ns, key) => Promise.resolve(store.get(`${ns}:${key}`) ?? null),
    };

    const mockFetch: typeof fetch = (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/user/repos") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { full_name: "igouss/pi-roam-github" },
              { full_name: "igouss/pi-roam-pr-arch-review" },
            ]),
            { status: 200 },
          ),
        );
      }
      if (url.pathname === "/repos/igouss/pi-roam-github/pulls") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                id: 10,
                number: 3,
                title: "Add PR view",
                body: "",
                state: "open",
                draft: false,
                merged_at: null,
                html_url: "https://github.com/igouss/pi-roam-github/pull/3",
                user: { login: "igouss" },
                head: { ref: "feat/pr-view", sha: "sha111", label: "igouss:feat/pr-view" },
                base: { ref: "main", sha: "sha000", label: "igouss:main" },
                labels: [],
              },
            ]),
            { status: 200 },
          ),
        );
      }
      if (url.pathname === "/repos/igouss/pi-roam-github/commits/sha111/status") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              statuses: [
                {
                  context: "pi-roam/architecture-review",
                  state: "success",
                  description: "Matches ARCHITECTURE.md",
                  target_url: "https://github.com/igouss/pi-roam-github/pull/3#review-1",
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.pathname === "/repos/igouss/pi-roam-github/commits/sha111/check-runs") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              check_runs: [
                {
                  name: "CI / test",
                  status: "in_progress",
                  conclusion: null,
                  html_url: "https://github.com/igouss/pi-roam-github/runs/99",
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const client = new GitHubApiClient({ secrets, fetchFn: mockFetch });

    const repos = await client.listAccessibleRepos(ctx, 20);
    assert.deepEqual(repos, ["igouss/pi-roam-github", "igouss/pi-roam-pr-arch-review"]);

    const prs = await client.listRepositoryPullRequests("igouss/pi-roam-github", ctx, {
      state: "all",
      limit: 10,
    });
    assert.equal(prs.length, 1);
    assert.equal(prs[0]?.title, "Add PR view");

    const checks = await client.getCommitChecks("igouss/pi-roam-github", "sha111", ctx);
    assert.equal(checks.ciState, "pending");
    assert.equal(checks.checks.length, 2);
    assert.equal(checks.checks[0]?.name, "pi-roam/architecture-review");
    assert.equal(checks.checks[0]?.status, "success");
    assert.equal(checks.checks[1]?.name, "CI / test");
    assert.equal(checks.checks[1]?.status, "pending");
  });

  it("refreshes a cached installation token once on HTTP 403 so permission upgrades take effect without restart", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    const store = new Map<string, string>([
      ["system:github/app-id", "6462006"],
      ["system:github/installation-id", "199312118"],
      ["system:github/private-key", privateKey],
    ]);
    const secrets: SecretLookup<Context> = {
      read: (ns, key) => Promise.resolve(store.get(`${ns}:${key}`) ?? null),
    };

    let mintCount = 0;
    let statusAttempts = 0;
    const mockFetch: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      if (url.pathname === "/app/installations/199312118/access_tokens") {
        mintCount += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              token: `ghs_tok_${String(mintCount)}`,
              expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            }),
            { status: 201 },
          ),
        );
      }
      if (url.pathname === "/repos/igouss/demo/pulls/1") {
        return Promise.resolve(
          new Response(JSON.stringify({ id: 1, number: 1, title: "Warm cache", state: "open" }), {
            status: 200,
          }),
        );
      }
      if (url.pathname === "/repos/igouss/demo/statuses/abc123") {
        statusAttempts += 1;
        if (auth === "Bearer ghs_tok_1") {
          return Promise.resolve(
            new Response(JSON.stringify({ message: "Resource not accessible by integration" }), {
              status: 403,
            }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 42,
              state: "success",
              context: "pi-roam/arch",
              description: "ok",
              target_url: null,
            }),
            { status: 201 },
          ),
        );
      }
      if (url.pathname === "/repos/igouss/demo/statuses/still403") {
        return Promise.resolve(
          new Response(JSON.stringify({ message: "Still forbidden" }), { status: 403 }),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const client = new GitHubApiClient({ secrets, fetchFn: mockFetch });
    await client.getPullRequest("igouss/demo", 1, ctx);
    assert.equal(mintCount, 1);

    const res = await client.setCommitStatus(
      { repo: "igouss/demo", sha: "abc123", state: "success", context: "pi-roam/arch", description: "ok" },
      ctx,
    );
    assert.equal(res.state, "success");
    assert.equal(mintCount, 2);
    assert.equal(statusAttempts, 2);

    await assert.rejects(
      () =>
        client.setCommitStatus(
          { repo: "igouss/demo", sha: "still403", state: "success", context: "pi-roam/arch", description: "ok" },
          ctx,
        ),
      /HTTP 403/,
    );
    assert.equal(mintCount, 3);
  });
});
