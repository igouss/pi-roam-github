// roam-test: server test/page-server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Settings } from "@earendil-works/pi-roam/v1/web";
import { assertNoPageErrors } from "@igouss/pi-roam-kit/testing/page";
import { GitHubWebhookSource } from "../contract.ts";

it("renders GitHubWebhookSource settings alongside igouss.webhooks and saves signing secret", async () => {
  const page = await componentPage({ as: "owner" });
  const sourceId = await page.make(GitHubWebhookSource, { name: "GitHub" });
  page.render(<Settings target={{ kind: "thing", workspace: page.team, thing: sourceId }} />);

  await page.screen.findByText("/x/igouss.webhooks/ingest/github");
  await page.screen.findByText(
    "Not configured (ingests refused until a Bearer token or signing secret is set)",
  );

  const signingInput = (await page.screen.findByLabelText(
    "Source signing secret (HMAC-SHA256)",
  )) as HTMLInputElement;
  await page.user.click(signingInput);
  await page.user.type(signingInput, "gh-webhook-secret");

  const saveBtn = await page.screen.findByRole("button", { name: "Save settings" });
  await page.user.click(saveBtn);
  await page.screen.findByText("Settings saved.");
  await page.screen.findByText("Configured");
  assertNoPageErrors(page);
});

it("hides configuration form for a non-owner Admin on GitHubWebhookSource settings", async () => {
  const page = await componentPage({ as: "admin" });
  const sourceId = await page.make(GitHubWebhookSource, { name: "GitHub" });
  page.render(<Settings target={{ kind: "thing", workspace: page.team, thing: sourceId }} />);

  await page.screen.findByText("/x/igouss.webhooks/ingest/github");
  await page.screen.findByText("No plugins are currently subscribed to events from this source.");
  assert.equal(
    page.screen.queryByRole("button", { name: "Save settings" }),
    null,
    "non-owner Admin must not see Save settings button",
  );
  assertNoPageErrors(page);
});
