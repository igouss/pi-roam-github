// Coding app rail section for GitHub Pull Requests:
// Mirrors Pi Roam's native collapsible rail sections (e.g. Automations / Archive),
// showing live open PR counts, per-PR status dots, and one-click navigation into the
// Pull Requests view inside the Coding app.

import { Button, SideNavigation } from "@earendil-works/elanor-react";
import { bool, idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
  CallSplitIcon,
  KeyboardArrowDownIcon,
  plugin,
  type Target,
  useLinks,
  useMessages,
  useNarrowViewport,
  usePageSlot,
  useThing,
  useThings,
} from "@earendil-works/pi-roam/v1/web";
import type { CodingRailSection } from "@earendil-works/pi-roam/v1/web/coding";
import { type CSSProperties, memo } from "react";
import {
  type GitHubTrackedPullRequest,
  GitHubWebhookSource,
  type GitHubWebhookSourceId,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { githubPlugin } from "./plugin.ts";
import { SelectedPrKey } from "./pr-selection-slot.ts";

const RailOpen = plugin("igouss.github").pageSlot<boolean>("pr-rail-open", {
  initial: true,
  stored: { version: 1, schema: bool() },
});

/** Coding rail section entry: placed in the body right above Automations (70) and Archive (90). */
export const PULL_REQUESTS_SECTION: CodingRailSection = {
  slot: "body",
  part: githubPlugin.id("pull-requests-rail"),
  order: 65,
  component: PullRequestsRailSection,
};

function PullRequestsRailSection({ root }: { readonly root: WorkspaceId }) {
  const { t } = useMessages(messages);
  const [open, setOpen] = usePageSlot(RailOpen);
  const [, setSelectedPr] = usePageSlot(SelectedPrKey);
  const links = useLinks();
  const list = useThings(root, { kind: GitHubWebhookSource });
  const githubThingId =
    list.kind === "ready" && list.rows.length > 0
      ? idOf(GitHubWebhookSource, list.rows[0]!)
      : undefined;
  const held = useThing(GitHubWebhookSource, root, githubThingId, ["pullRequests"]);

  if (githubThingId === undefined) {
    return null;
  }

  const allPrs: readonly GitHubTrackedPullRequest[] =
    held.kind === "ready" ? held.held.data.pullRequests.pullRequests : [];
  const openPrs = allPrs.filter((pr) => pr.state === "open");
  const boardTarget: Target = {
    kind: "thing",
    workspace: root,
    thing: githubThingId,
  };

  return (
    <SideNavigation.Root
      aria-label={t("pullRequestsTitle")}
      data-github-pr-section={open ? "open" : "folded"}
    >
      <SideNavigation.List>
        <SideNavigation.Item>
          <FoldLine
            count={String(openPrs.length)}
            onToggle={setOpen}
            open={open}
            title={t("pullRequestsTitle")}
          />
        </SideNavigation.Item>
        {open ? (
          <>
            {openPrs.slice(0, 12).map((pr) => (
              <PullRequestRow
                key={pr.key}
                githubThingId={githubThingId}
                onSelect={() => setSelectedPr(pr.key)}
                pr={pr}
                root={root}
              />
            ))}
            <SideNavigation.Item data-github-pr-open-all="">
              <SideNavigation.Link
                href={links.href(boardTarget)}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) {
                    return;
                  }
                  event.preventDefault();
                  links.open(boardTarget);
                }}
                style={{ ...ALL_LINK, opacity: 0.78 }}
              >
                <span style={ONE_LINE}>{t("railOpenAll")}</span>
              </SideNavigation.Link>
            </SideNavigation.Item>
          </>
        ) : null}
      </SideNavigation.List>
    </SideNavigation.Root>
  );
}

function FoldLine({
  title,
  count,
  open,
  onToggle,
}: {
  readonly title: string;
  readonly count: string;
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
}) {
  const { height, font } = useRowLook();
  return (
    <Button
      aria-expanded={open}
      data-github-pr-fold=""
      hierarchy="tertiary"
      onClick={() => onToggle(!open)}
      style={{ ...FOLD_LINE, font, minBlockSize: height }}
    >
      <span style={ICON}>
        <CallSplitIcon />
      </span>
      <span style={{ ...ONE_LINE, flex: 1, minWidth: 0 }}>{title}</span>
      <span style={{ flex: "none", font: "var(--semantic-typography-ui-tertiary)" }}>{count}</span>
      <span aria-hidden style={{ ...ICON, rotate: open ? undefined : "-90deg" }}>
        <KeyboardArrowDownIcon />
      </span>
    </Button>
  );
}

function shortRepoName(repo: string): string {
  const parts = repo.split("/");
  return parts[1] ?? repo;
}

function ciDotColor(pr: GitHubTrackedPullRequest): string {
  if (pr.draft) return "var(--semantic-color-text-tertiary, #888)";
  if (pr.ciState === "failure" || pr.reviewState === "changes_requested") {
    return "var(--semantic-color-status-danger, #e5534b)";
  }
  if (pr.ciState === "pending") {
    return "var(--semantic-color-status-warning, #d29922)";
  }
  if (pr.ciState === "success" || pr.reviewState === "approved") {
    return "var(--semantic-color-status-success, #3fb950)";
  }
  return "var(--semantic-color-text-secondary, #8b949e)";
}

const PullRequestRow = memo(function PullRequestRow({
  pr,
  root,
  githubThingId,
  onSelect,
}: {
  readonly pr: GitHubTrackedPullRequest;
  readonly root: WorkspaceId;
  readonly githubThingId: GitHubWebhookSourceId;
  readonly onSelect: () => void;
}) {
  const links = useLinks();
  const { height, font } = useRowLook();
  const target: Target = {
    kind: "thing",
    workspace: root,
    thing: githubThingId,
  };

  return (
    <SideNavigation.Item data-github-pr-row={pr.key}>
      <SideNavigation.Link
        href={links.href(target)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          onSelect();
          links.open(target);
        }}
        style={{ ...ROW_LINK, font, minBlockSize: height, ...(pr.draft ? { opacity: 0.65 } : {}) }}
      >
        <span style={ROW}>
          <span
            aria-hidden
            style={{
              width: "7px",
              height: "7px",
              borderRadius: "50%",
              flex: "none",
              backgroundColor: ciDotColor(pr),
            }}
          />
          <span style={{ ...ONE_LINE, flex: 1, minWidth: 0 }}>{pr.title}</span>
          <span style={REPO_TAG}>
            {shortRepoName(pr.repo)}#{pr.number}
          </span>
        </span>
      </SideNavigation.Link>
    </SideNavigation.Item>
  );
});

function useRowLook(): { readonly height: string; readonly font: string } {
  const narrow = useNarrowViewport();
  return {
    height: `var(--semantic-dimension-size-${narrow ? "large" : "medium"})`,
    font: `var(--semantic-typography-ui-${narrow ? "primary" : "secondary"})`,
  };
}

const ONE_LINE: CSSProperties = {
  display: "block",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const ICON: CSSProperties = {
  display: "inline-flex",
  flex: "none",
  inlineSize: "var(--semantic-dimension-size-icon)",
  color: "var(--semantic-color-icon-secondary)",
};

const FOLD_LINE = {
  "--semantic-color-background-fill-ghost-hover":
    "var(--semantic-color-background-fill-ghost-neutral-hover)",
  "--semantic-color-background-fill-ghost-active":
    "var(--semantic-color-background-fill-ghost-neutral-active)",
  inlineSize: "100%",
  justifyContent: "flex-start",
  gap: "var(--semantic-dimension-space-control-gap-large)",
  paddingBlock: 0,
  paddingInline: "var(--rail-row-start, 0.5rem) var(--rail-row-end, 0.5rem)",
  color: "var(--semantic-color-text-secondary)",
  textAlign: "start",
} as CSSProperties;

const ROW_LINK: CSSProperties = {
  paddingInlineStart:
    "calc(var(--rail-row-start, 0.5rem) + var(--semantic-dimension-size-icon) + var(--semantic-dimension-space-control-gap-large))",
  paddingInlineEnd: "var(--rail-row-end, 0.5rem)",
};

const ALL_LINK: CSSProperties = {
  ...ROW_LINK,
  font: "var(--semantic-typography-ui-tertiary)",
};

const ROW: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  inlineSize: "100%",
  minInlineSize: 0,
};

const REPO_TAG: CSSProperties = {
  flex: "none",
  maxWidth: "110px",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  color: "var(--semantic-color-text-secondary)",
  font: "var(--semantic-typography-ui-tertiary)",
};
