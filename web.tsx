import {
  agentTool,
  type ComposeContext,
  defineFacet,
  type RegistryTable,
  Translations,
} from "@earendil-works/pi-roam/v1";
import { CloudSyncIcon, type ThingSettingsProps, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import {
  WEBHOOK_SOURCE_SETTINGS_READ,
  WebhookSourceSettingsView,
} from "igouss-webhooks/contract.web";
import type { ComponentType } from "react";
import { GitHubPullRequestsView, GitHubWebhookSource } from "./contract.ts";
import {
  type GitHubPrAction,
  type GitHubPrActionProps,
  GitHubPrActions,
} from "./contract.web.ts";
import { messages } from "./messages.ts";
import { GitHubPullRequestsScreen } from "./pr-board-view.tsx";
import { PULL_REQUESTS_SECTION } from "./pr-rail-section.tsx";

interface GitHubPrActionV1 {
  readonly id: string;
  readonly order?: number;
  readonly component: ComponentType<GitHubPrActionProps>;
}

function upgradePrActionsV1(old: readonly GitHubPrActionV1[]): readonly GitHubPrAction[] {
  return old.map((action) => ({
    slot: "detail-header",
    part: action.id,
    order: action.order,
    component: action.component,
  }));
}

function downgradePrActionsToV1(current: readonly GitHubPrAction[]): readonly GitHubPrActionV1[] {
  return current
    .filter((action) => action.slot === "detail-header")
    .map((action) => ({
      id: action.part,
      order: action.order,
      component: action.component,
    }));
}

function composePrActions(
  table: RegistryTable<readonly GitHubPrAction[]>,
  { report }: ComposeContext,
): readonly GitHubPrAction[] {
  const seen = new Map<string, string>();
  const out: { action: GitHubPrAction; order: number; index: number }[] = [];
  let index = 0;
  for (const { value, plugin } of table) {
    for (const action of value) {
      const prev = seen.get(action.part);
      if (prev !== undefined) {
        report({
          message: `GitHub PR action "${action.part}" is contributed twice`,
          plugins: [prev, plugin],
        });
        continue;
      }
      seen.set(action.part, plugin);
      out.push({ action, order: action.order ?? 50, index: index++ });
    }
  }
  out.sort((a, b) => a.order - b.order || a.index - b.index);
  return out.map((e) => e.action);
}

function GitHubSourceSettings({
  held,
  readOnly,
}: ThingSettingsProps<typeof GitHubWebhookSource, typeof WEBHOOK_SOURCE_SETTINGS_READ>) {
  return (
    <WebhookSourceSettingsView
      deliveries={held.data.deliveries}
      lastDeliveryAt={held.data.lastDeliveryAt}
      manage={held.can.manage}
      readOnly={readOnly}
      settings={held.data.settings}
      subscribers={held.data.subscribers}
    />
  );
}

export default defineFacet((host, self) => {
  host.serve(GitHubPrActions, {
    compose: composePrActions,
    accepts: {
      1: {
        contribution: (old: readonly GitHubPrActionV1[]) => upgradePrActionsV1(old),
        value: downgradePrActionsToV1,
      },
    },
  });
  thingPage(self, GitHubWebhookSource, {
    title: messages.message("webhooksTitle"),
    icon: CloudSyncIcon,
    views: [
      {
        id: GitHubPullRequestsView,
        title: messages.message("pullRequestsTitle"),
        area: "main",
        component: GitHubPullRequestsScreen,
        read: ["pullRequests"],
      },
    ],
    configuration: true,
    settings: { component: GitHubSourceSettings, read: WEBHOOK_SOURCE_SETTINGS_READ },
  });
  thingMention(self, GitHubWebhookSource, {
    title: messages.message("webhooksTitle"),
    icon: CloudSyncIcon,
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "status"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardStatus"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "list-deliveries"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardListDeliveries"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "get-delivery"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardGetDelivery"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "get-pr"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardGetPr"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "list-pr-files"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardListPrFiles"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "list-pr-comments"), {
    describe: () => ({
      kind: "read",
      verb: messages.message("cardListPrComments"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "comment-pr"), {
    describe: () => ({
      kind: "tool",
      verb: messages.message("cardCommentPr"),
    }),
  });
  toolCard(self, agentTool(GitHubWebhookSource.name, "submit-pr-review"), {
    describe: () => ({
      kind: "tool",
      verb: messages.message("cardSubmitPrReview"),
    }),
  });
  self.contribute(CodingRailSections, [PULL_REQUESTS_SECTION]);
  self.contribute(Translations, messages.translations);
});
