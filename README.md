# GitHub

Strongly-typed GitHub webhook source and event streams for Pi Roam, built on `igouss.webhooks`.

## Subscribing to Typed GitHub Events (Server Plugins)

Consumers import typed event tokens from `igouss-github/contract` and register handlers via `igouss-webhooks/contract.server` — no raw event strings or untyped JSON casts:

```ts
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { GitHubPullRequestEvent, GitHubWorkflowRunEvent } from "igouss-github/contract";
import { onWebhookEvent, WebhookSubscribers } from "igouss-webhooks/contract.server";
import { myPlugin } from "./plugin.ts";

export default defineFacet((host) => {
  contribute(host, myPlugin.id("github-hooks"), (self) => {
    self.contribute(WebhookSubscribers, [
      onWebhookEvent(GitHubPullRequestEvent, {
        name: myPlugin.id("pr-opened"),
        match: (pr) => pr.action === "opened" && !pr.pullRequest.draft,
        handle: async ({ payload, deliveryId }, ctx) => {
          console.log(deliveryId, payload.repository.fullName, payload.pullRequest.title);
        },
      }),
      onWebhookEvent(GitHubWorkflowRunEvent, {
        name: myPlugin.id("ci-failed"),
        match: (run) => run.action === "completed" && run.workflowRun.conclusion === "failure",
        handle: async ({ payload }, ctx) => {
          console.log(payload.repository.fullName, payload.workflowRun.name);
        },
      }),
    ]);
  });
});
```

## Watching Typed Native Chord Events (Server, Worker, or Web UI)

`GitHubWebhookSource` (`igouss.github.webhooks`) implements `WebhookSource` and also emits native typed Chord `events` (`push`, `pullRequest`, `pullRequestReview`, `issues`, `issueComment`, `workflowRun`, `checkRun`, `releaseEvent`) behind its `events` tick.

## Development

```sh
npm install --ignore-scripts
npm run check
npm test
```
