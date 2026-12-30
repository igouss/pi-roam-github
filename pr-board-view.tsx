// Main Pull Requests dashboard view on `GitHubWebhookSource`, shown inside the Coding app.

import { Button, Stack, Text } from "@earendil-works/elanor-react";
import {
  CallSplitIcon,
  CheckIcon,
  CloudSyncIcon,
  ErrorIcon,
  ErrorLine,
  type ThingViewProps,
  useAction,
  useMessages,
  useNarrowViewport,
  usePageSlot,
  useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  GitHubCheckSummary,
  GitHubPullRequestComment,
  GitHubPullRequestFile,
  GitHubTrackedPullRequest,
  GitHubWebhookSource,
} from "./contract.ts";
import { GitHubPrActions } from "./contract.web.tsx";
import { messages } from "./messages.ts";
import { SelectedPrKey } from "./pr-selection-slot.ts";

type StateFilter = "open" | "merged" | "closed" | "all";

interface LoadedPrDetail {
  readonly key: string;
  readonly files: readonly GitHubPullRequestFile[];
  readonly comments: readonly GitHubPullRequestComment[];
  readonly checks: readonly GitHubCheckSummary[];
  readonly ciState: GitHubTrackedPullRequest["ciState"];
}

function shortRepo(repo: string): string {
  return repo.split("/")[1] ?? repo;
}

function pillColors(tone: "success" | "danger" | "warning" | "muted" | "purple"): CSSProperties {
  const palette = {
    success: { bg: "rgba(63, 185, 80, 0.14)", fg: "#3fb950", border: "rgba(63, 185, 80, 0.35)" },
    danger: { bg: "rgba(229, 83, 75, 0.14)", fg: "#e5534b", border: "rgba(229, 83, 75, 0.35)" },
    warning: { bg: "rgba(210, 153, 34, 0.15)", fg: "#d29922", border: "rgba(210, 153, 34, 0.35)" },
    purple: { bg: "rgba(163, 113, 247, 0.16)", fg: "#a371f7", border: "rgba(163, 113, 247, 0.35)" },
    muted: { bg: "rgba(139, 148, 158, 0.14)", fg: "#8b949e", border: "rgba(139, 148, 158, 0.3)" },
  }[tone];
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: "2px 8px",
    borderRadius: "999px",
    fontSize: "12px",
    fontWeight: 500,
    backgroundColor: palette.bg,
    color: palette.fg,
    border: `1px solid ${palette.border}`,
    whiteSpace: "nowrap",
  };
}

function statusPillForPr(pr: GitHubTrackedPullRequest): { label: string; style: CSSProperties } {
  if (pr.merged) return { label: "Merged", style: pillColors("purple") };
  if (pr.state === "closed") return { label: "Closed", style: pillColors("danger") };
  if (pr.draft) return { label: "Draft", style: pillColors("muted") };
  return { label: "Open", style: pillColors("success") };
}

function ciPill(state: GitHubTrackedPullRequest["ciState"]): { label: string; style: CSSProperties } | null {
  if (state === "success") return { label: "Checks passed", style: pillColors("success") };
  if (state === "failure") return { label: "Checks failed", style: pillColors("danger") };
  if (state === "pending") return { label: "Checks pending", style: pillColors("warning") };
  return null;
}

function reviewPill(state: GitHubTrackedPullRequest["reviewState"]): { label: string; style: CSSProperties } | null {
  if (state === "approved") return { label: "Approved", style: pillColors("success") };
  if (state === "changes_requested") return { label: "Changes requested", style: pillColors("danger") };
  if (state === "commented") return { label: "Reviewed", style: pillColors("muted") };
  return null;
}

function relativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export function GitHubPullRequestsScreen({
  workspace,
  held,
}: ThingViewProps<typeof GitHubWebhookSource, ["pullRequests"]>) {
  const { pullRequests: board } = held.data;
  const readCap = held.can.githubRead;
  const syncAction = useAction(held);
  const detailAction = useAction(held);
  const { t } = useMessages(messages);
  const narrow = useNarrowViewport();
  const [selectedKey, setSelectedKey] = usePageSlot(SelectedPrKey);
  const prActions = useRegistry(GitHubPrActions) ?? [];

  const [stateFilter, setStateFilter] = useState<StateFilter>("open");
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [detail, setDetail] = useState<LoadedPrDetail | null>(null);
  const autoSyncedRef = useRef(false);

  // Trigger an initial sync once if the board has never been synced yet.
  useEffect(() => {
    if (autoSyncedRef.current || board.syncedAt !== null || readCap === undefined) return;
    autoSyncedRef.current = true;
    void syncAction.run((ctx) => readCap.syncPullRequests({}, ctx));
  }, [board.syncedAt, readCap, syncAction]);

  const repos = useMemo(() => {
    const set = new Set<string>(board.repos);
    for (const pr of board.pullRequests) set.add(pr.repo);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [board.repos, board.pullRequests]);

  const filteredPrs = useMemo(() => {
    return board.pullRequests.filter((pr) => {
      if (repoFilter !== "all" && pr.repo !== repoFilter) return false;
      if (stateFilter === "open") return pr.state === "open";
      if (stateFilter === "merged") return pr.merged;
      if (stateFilter === "closed") return pr.state === "closed" && !pr.merged;
      return true;
    });
  }, [board.pullRequests, repoFilter, stateFilter]);

  const selectedPr = useMemo(() => {
    if (selectedKey !== null) {
      const exact = board.pullRequests.find((pr) => pr.key === selectedKey);
      if (exact !== undefined) return exact;
    }
    return filteredPrs[0] ?? null;
  }, [board.pullRequests, filteredPrs, selectedKey]);

  const loadPrDetails = useCallback(
    (pr: GitHubTrackedPullRequest) => {
      if (readCap === undefined) return;
      void detailAction.run(async (ctx) => {
        const [files, comments, checkRes] = await Promise.all([
          readCap.listPullRequestFiles({ repo: pr.repo, pullNumber: pr.number }, ctx),
          readCap.listPullRequestComments({ repo: pr.repo, pullNumber: pr.number }, ctx),
          pr.headSha.length > 0
            ? readCap.getCommitChecks({ repo: pr.repo, sha: pr.headSha }, ctx)
            : Promise.resolve({ ciState: pr.ciState, checks: pr.checks }),
        ]);
        setDetail({
          key: pr.key,
          files,
          comments,
          checks: checkRes.checks,
          ciState: checkRes.ciState,
        });
      });
    },
    [detailAction, readCap],
  );

  useEffect(() => {
    if (selectedPr === null) {
      setDetail(null);
      return;
    }
    if (detail?.key === selectedPr.key) return;
    loadPrDetails(selectedPr);
  }, [selectedPr, detail?.key, loadPrDetails]);

  const counts = useMemo(() => {
    let open = 0;
    let merged = 0;
    let closed = 0;
    for (const pr of board.pullRequests) {
      if (repoFilter !== "all" && pr.repo !== repoFilter) continue;
      if (pr.state === "open") open += 1;
      else if (pr.merged) merged += 1;
      else closed += 1;
    }
    return { open, merged, closed, all: open + merged + closed };
  }, [board.pullRequests, repoFilter]);

  const activeDetail = selectedPr !== null && detail?.key === selectedPr.key ? detail : null;
  const shownChecks = activeDetail?.checks ?? selectedPr?.checks ?? [];

  return (
    <div style={CONTAINER} data-github-pr-board="">
      <div style={HEADER}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <CallSplitIcon />
          <Stack gap="xSmall">
            <Text>
              <strong>{t("pullRequestsTitle")}</strong>
            </Text>
            {board.syncedAt !== null && (
              <span style={MUTED_TEXT}>Synced {relativeTime(board.syncedAt)}</span>
            )}
          </Stack>
        </div>
        {readCap !== undefined && (
          <Button
            data-github-pr-sync=""
            pending={syncAction.pending}
            onClick={() =>
              syncAction.run((ctx) =>
                readCap.syncPullRequests(repoFilter === "all" ? {} : { repos: [repoFilter] }, ctx),
              )
            }
          >
            <CloudSyncIcon /> {syncAction.pending ? t("syncingButton") : t("syncButton")}
          </Button>
        )}
      </div>

      <ErrorLine text={syncAction.error} />

      <div style={FILTER_BAR}>
        {(["open", "merged", "closed", "all"] as const).map((tab) => {
          const active = stateFilter === tab;
          const label =
            tab === "open"
              ? `${t("filterOpen")} (${counts.open})`
              : tab === "merged"
                ? `${t("filterMerged")} (${counts.merged})`
                : tab === "closed"
                  ? `${t("filterClosed")} (${counts.closed})`
                  : `${t("filterAll")} (${counts.all})`;
          return (
            <button
              key={tab}
              type="button"
              data-github-pr-filter={tab}
              onClick={() => setStateFilter(tab)}
              style={chipStyle(active)}
            >
              {label}
            </button>
          );
        })}

        {repos.length > 0 && (
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginInlineStart: "auto" }}>
            <button
              type="button"
              onClick={() => setRepoFilter("all")}
              style={chipStyle(repoFilter === "all")}
            >
              {t("allRepos")}
            </button>
            {repos.map((repo) => (
              <button
                key={repo}
                type="button"
                onClick={() => setRepoFilter(repo)}
                style={chipStyle(repoFilter === repo)}
              >
                {shortRepo(repo)}
              </button>
            ))}
          </div>
        )}
      </div>

      {filteredPrs.length === 0 ? (
        <div style={EMPTY_BOX} data-github-pr-empty="">
          <Text>{t("noPrs")}</Text>
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: narrow ? "1fr" : "minmax(280px, 1fr) minmax(340px, 1.35fr)",
            gap: "16px",
            alignItems: "start",
            minHeight: 0,
            flex: 1,
          }}
        >
          <Stack gap="xSmall" data-github-pr-list="">
            {filteredPrs.map((pr) => {
              const isSelected = selectedPr?.key === pr.key;
              const status = statusPillForPr(pr);
              const ci = ciPill(pr.ciState);
              const rev = reviewPill(pr.reviewState);
              return (
                <button
                  key={pr.key}
                  type="button"
                  data-github-pr-card={pr.key}
                  onClick={() => setSelectedKey(pr.key)}
                  style={{
                    ...PR_CARD,
                    borderColor: isSelected
                      ? "var(--semantic-color-border-focus, #58a6ff)"
                      : "var(--semantic-color-border-subtle, rgba(127,127,127,0.25))",
                    backgroundColor: isSelected
                      ? "var(--semantic-color-background-surface-raised, rgba(88, 166, 255, 0.08))"
                      : "transparent",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", width: "100%" }}>
                    <span style={MUTED_TEXT}>
                      {shortRepo(pr.repo)}#{pr.number}
                    </span>
                    <span style={MUTED_TEXT}>{relativeTime(pr.updatedAt)}</span>
                  </div>
                  <div style={{ fontWeight: 600, textAlign: "start", lineHeight: 1.35 }}>{pr.title}</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                    <span style={status.style}>{status.label}</span>
                    {ci !== null && <span style={ci.style}>{ci.label}</span>}
                    {rev !== null && <span style={rev.style}>{rev.label}</span>}
                  </div>
                  <div style={MUTED_TEXT}>
                    @{pr.authorLogin} · <code>{pr.headRef}</code> → <code>{pr.baseRef}</code>
                  </div>
                </button>
              );
            })}
          </Stack>

          {selectedPr === null ? (
            <div style={EMPTY_BOX}>
              <Text>{t("selectPrHint")}</Text>
            </div>
          ) : (
            <div style={DETAIL_PANE} data-github-pr-detail={selectedPr.key}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", alignItems: "flex-start" }}>
                <Stack gap="xSmall">
                  <span style={MUTED_TEXT}>
                    {selectedPr.repo}#{selectedPr.number} · @{selectedPr.authorLogin}
                  </span>
                  <Text>
                    <strong>{selectedPr.title}</strong>
                  </Text>
                  <span style={MUTED_TEXT}>
                    <code>{selectedPr.headRef}</code> → <code>{selectedPr.baseRef}</code> (
                    <code>{selectedPr.headSha.slice(0, 8)}</code>)
                  </span>
                </Stack>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end" }}>
                  {prActions.map((action) => {
                    const ActionComponent = action.component;
                    return (
                      <ActionComponent
                        key={action.id}
                        onRefreshPr={() => loadPrDetails(selectedPr)}
                        pr={selectedPr}
                        workspace={workspace}
                      />
                    );
                  })}
                  {readCap !== undefined && (
                    <Button
                      hierarchy="secondary"
                      pending={detailAction.pending}
                      onClick={() => loadPrDetails(selectedPr)}
                    >
                      {t("refreshPrButton")}
                    </Button>
                  )}
                  <a
                    href={selectedPr.htmlUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={EXTERNAL_LINK}
                  >
                    {t("openOnGitHub")} ↗
                  </a>
                </div>
              </div>

              <ErrorLine text={detailAction.error} />

              <section style={SECTION}>
                <div style={SECTION_TITLE}>{t("checksHeading")}</div>
                {shownChecks.length === 0 ? (
                  <span style={MUTED_TEXT}>{t("noChecks")}</span>
                ) : (
                  <Stack gap="xSmall">
                    {shownChecks.map((check) => (
                      <div key={`${check.name}:${check.status}`} style={CHECK_ROW}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                          {check.status === "success" ? (
                            <span style={{ color: "#3fb950", display: "inline-flex" }}>
                              <CheckIcon />
                            </span>
                          ) : check.status === "failure" ? (
                            <span style={{ color: "#e5534b", display: "inline-flex" }}>
                              <ErrorIcon />
                            </span>
                          ) : (
                            <span
                              style={{
                                width: "8px",
                                height: "8px",
                                borderRadius: "50%",
                                backgroundColor: check.status === "pending" ? "#d29922" : "#8b949e",
                                marginInline: "4px",
                              }}
                            />
                          )}
                          <strong>{check.name}</strong>
                        </span>
                        <span style={{ ...MUTED_TEXT, flex: 1 }}>{check.description}</span>
                        {check.targetUrl !== null && (
                          <a href={check.targetUrl} target="_blank" rel="noreferrer" style={{ fontSize: "12px" }}>
                            Details ↗
                          </a>
                        )}
                      </div>
                    ))}
                  </Stack>
                )}
              </section>

              <section style={SECTION}>
                <div style={SECTION_TITLE}>
                  {t("filesHeading")} {activeDetail !== null ? `(${activeDetail.files.length})` : ""}
                </div>
                {activeDetail === null ? (
                  <span style={MUTED_TEXT}>Loading changed files...</span>
                ) : (
                  <Stack gap="xSmall">
                    {activeDetail.files.map((file) => (
                      <div key={file.filename} style={FILE_ROW}>
                        <code style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                          {file.filename}
                        </code>
                        <span style={{ color: "#3fb950", fontSize: "12px" }}>+{file.additions}</span>
                        <span style={{ color: "#e5534b", fontSize: "12px" }}>-{file.deletions}</span>
                      </div>
                    ))}
                  </Stack>
                )}
              </section>

              <section style={SECTION}>
                <div style={SECTION_TITLE}>
                  {t("commentsHeading")} {activeDetail !== null ? `(${activeDetail.comments.length})` : ""}
                </div>
                {activeDetail === null ? (
                  <span style={MUTED_TEXT}>Loading comments...</span>
                ) : activeDetail.comments.length === 0 ? (
                  <span style={MUTED_TEXT}>{t("noComments")}</span>
                ) : (
                  <Stack gap="xSmall">
                    {activeDetail.comments.map((comment) => (
                      <div key={`${comment.kind}-${comment.id}`} style={COMMENT_BOX}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                          <strong>@{comment.authorLogin}</strong>
                          <span style={MUTED_TEXT}>
                            {comment.path !== null
                              ? `${comment.path}${comment.line !== null ? `:${comment.line}` : ""}`
                              : comment.kind}
                          </span>
                        </div>
                        <div style={{ whiteSpace: "pre-wrap", fontSize: "13px", lineHeight: 1.45 }}>
                          {comment.body}
                        </div>
                      </div>
                    ))}
                  </Stack>
                )}
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function chipStyle(active: boolean): CSSProperties {
  return {
    padding: "4px 10px",
    borderRadius: "999px",
    fontSize: "12px",
    fontWeight: active ? 600 : 400,
    cursor: "pointer",
    border: active
      ? "1px solid var(--semantic-color-border-focus, #58a6ff)"
      : "1px solid var(--semantic-color-border-subtle, rgba(127,127,127,0.3))",
    backgroundColor: active ? "rgba(88, 166, 255, 0.14)" : "transparent",
    color: "inherit",
  };
}

const CONTAINER: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "14px",
  padding: "16px 20px",
  height: "100%",
  overflow: "auto",
  boxSizing: "border-box",
};

const HEADER: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "12px",
  flexWrap: "wrap",
};

const FILTER_BAR: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  flexWrap: "wrap",
};

const MUTED_TEXT: CSSProperties = {
  fontSize: "12px",
  color: "var(--semantic-color-text-secondary, #8b949e)",
};

const EMPTY_BOX: CSSProperties = {
  padding: "24px",
  borderRadius: "8px",
  border: "1px dashed var(--semantic-color-border-subtle, rgba(127,127,127,0.3))",
  textAlign: "center",
};

const PR_CARD: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "6px",
  width: "100%",
  padding: "10px 12px",
  borderRadius: "8px",
  border: "1px solid",
  cursor: "pointer",
  color: "inherit",
  textAlign: "start",
};

const DETAIL_PANE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "16px",
  padding: "14px 16px",
  borderRadius: "10px",
  border: "1px solid var(--semantic-color-border-subtle, rgba(127,127,127,0.25))",
};

const SECTION: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  paddingTop: "10px",
  borderTop: "1px solid var(--semantic-color-border-subtle, rgba(127,127,127,0.2))",
};

const SECTION_TITLE: CSSProperties = {
  fontSize: "13px",
  fontWeight: 600,
};

const CHECK_ROW: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  fontSize: "13px",
  flexWrap: "wrap",
};

const FILE_ROW: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  fontSize: "12px",
};

const COMMENT_BOX: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "4px",
  padding: "8px 10px",
  borderRadius: "6px",
  backgroundColor: "rgba(127, 127, 127, 0.08)",
};

const EXTERNAL_LINK: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  padding: "6px 10px",
  borderRadius: "6px",
  fontSize: "13px",
  textDecoration: "none",
  border: "1px solid var(--semantic-color-border-subtle, rgba(127,127,127,0.35))",
  color: "inherit",
};
