import { nul, str, union } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";

/** Selected PR key (`owner/repo#number`) shared between the Coding rail and the Pull Requests view. */
export const SelectedPrKey = plugin("igouss.github").pageSlot<string | null>("selected-pr-key", {
  initial: null,
  stored: { version: 1, schema: union([str(), nul()]) },
});
