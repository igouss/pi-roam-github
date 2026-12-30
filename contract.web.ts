import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { plugin as webPlugin } from "@earendil-works/pi-roam/v1/web";
import type { ComponentType } from "react";
import type { GitHubTrackedPullRequest } from "./contract.ts";
import { githubPlugin } from "./plugin.ts";

/** Web plugin handle for `igouss.github` page slots and component tokens. */
export const githubWeb = webPlugin(githubPlugin.name);

/** Props passed to each plugin action rendered in the Pull Requests view detail header. */
export interface GitHubPrActionProps {
  readonly workspace: WorkspaceId;
  readonly pr: GitHubTrackedPullRequest;
  readonly onRefreshPr: () => void;
}

/** Named slots on the GitHub Pull Requests screen that accept contributed actions. */
export type GitHubPrActionSlot = "detail-header";

/**
 * One pluggable action contributed by another plugin into the GitHub Pull Requests view,
 * following Pi Roam's place-registry entry shape (`slot`, `part`, `order?`, `component`).
 */
export interface GitHubPrAction {
  readonly slot: GitHubPrActionSlot;
  /** Unique namespaced part identifier (`<plugin>.<name>`): first in plugin order wins, duplicates reported. */
  readonly part: string;
  readonly order?: number;
  readonly component: ComponentType<GitHubPrActionProps>;
}

/**
 * Web UI place registry of actions shown in the Pull Requests view.
 * Consumer plugins (such as `igouss.pr-arch-review`) contribute entries here without
 * coupling `igouss.github` to any consumer plugin.
 */
export const GitHubPrActions = githubPlugin.registry<
  readonly GitHubPrAction[],
  readonly GitHubPrAction[]
>("pr-actions", { version: 2 });
