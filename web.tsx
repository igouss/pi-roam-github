import { agentTool, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CloudSyncIcon, type ThingSettingsProps, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { toolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import {
  WEBHOOK_SOURCE_SETTINGS_READ,
  WebhookSourceSettingsView,
} from "igouss-webhooks/contract.web";
import { GitHubPullRequestsView, GitHubWebhookSource } from "./contract.ts";
import { messages } from "./messages.ts";
import { GitHubPullRequestsScreen } from "./pr-board-view.tsx";
import { PULL_REQUESTS_SECTION } from "./pr-rail-section.tsx";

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

export default defineFacet((_host, self) => {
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
