import { nul, str, union } from "@earendil-works/pi-roam/v1";
import { githubWeb } from "./contract.web.ts";

/** Selected PR key (`owner/repo#number`) shared between the Coding rail and the Pull Requests view. */
export const SelectedPrKey = githubWeb.pageSlot<string | null>("selected-pr-key", {
  initial: null,
  stored: { version: 1, schema: union([str(), nul()]) },
});
