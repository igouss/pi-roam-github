import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ComponentType } from "react";
import type { GitHubTrackedPullRequest } from "./contract.ts";
import { githubPlugin } from "./plugin.ts";

/** Props passed to each plugin action rendered in the Pull Requests view detail header. */
export interface GitHubPrActionProps {
  readonly workspace: WorkspaceId;
  readonly pr: GitHubTrackedPullRequest;
  readonly onRefreshPr: () => void;
}

/** One pluggable action contributed by another plugin into the GitHub Pull Requests detail header. */
export interface GitHubPrAction {
  readonly id: string;
  readonly order?: number;
  readonly component: ComponentType<GitHubPrActionProps>;
}

/**
 * Web UI Registry of actions shown in the Pull Requests detail header.
 * Consumer plugins (such as `igouss.pr-arch-review`) contribute buttons here without
 * coupling `igouss.github` to any consumer plugin.
 */
export const GitHubPrActions = githubPlugin.registry<
  readonly GitHubPrAction[],
  readonly GitHubPrAction[]
>("pr-actions", { version: 1 });
