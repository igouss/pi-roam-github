// Main Pull Requests dashboard view on `GitHubWebhookSource`, shown inside the Coding app.

import { Button, EmptyState, SegmentedControl, Stack, Text } from "@earendil-works/elanor-react";
import { reportError } from "@earendil-works/pi-roam/v1";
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
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  GitHubCheckSummary,
  GitHubPullRequestComment,
  GitHubPullRequestFile,
  GitHubTrackedPullRequest,
  GitHubWebhookSource,
} from "./contract.ts";
import { type GitHubPrAction, GitHubPrActions } from "./contract.web.ts";
import { messages } from "./messages.ts";
import styles from "./pr-board-view.module.css";
import { SelectedPrKey } from "./pr-selection-slot.ts";

const NO_PR_ACTIONS: readonly GitHubPrAction[] = [];

interface PrActionBoundaryProps {
  readonly part: string;
  /** Values whose change resets a caught error (e.g. hot-reloaded component or newly selected PR). */
  readonly code: readonly unknown[];
  readonly children: ReactNode;
}

interface PrActionBoundaryState {
  readonly code: readonly unknown[];
  readonly failed: boolean;
}

/** Isolates a contributed PR action so a render throw never blanks the Pull Requests screen. */
class PrActionBoundary extends Component<PrActionBoundaryProps, PrActionBoundaryState> {
  constructor(props: PrActionBoundaryProps) {
    super(props);
    this.state = { code: props.code, failed: false };
  }

  static getDerivedStateFromProps(
    props: PrActionBoundaryProps,
    state: PrActionBoundaryState,
  ): Partial<PrActionBoundaryState> | null {
    const same =
      props.code.length === state.code.length &&
      props.code.every((value, index) => value === state.code[index]);
    return same ? null : { code: props.code, failed: false };
  }

  static getDerivedStateFromError(): Partial<PrActionBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    reportError(`igouss.github: PR action "${this.props.part}" failed`, error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

type StateFilter = "open" | "merged" | "closed" | "all";
type PillTone = "success" | "danger" | "warning" | "info" | "muted";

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

function pillClass(tone: PillTone): string {
  switch (tone) {
    case "success":
      return `${styles.pill} ${styles.pillSuccess}`;
    case "danger":
      return `${styles.pill} ${styles.pillDanger}`;
    case "warning":
      return `${styles.pill} ${styles.pillWarning}`;
    case "info":
      return `${styles.pill} ${styles.pillInfo}`;
    case "muted":
      return `${styles.pill} ${styles.pillMuted}`;
  }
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
  const prActions = useRegistry(GitHubPrActions) ?? NO_PR_ACTIONS;
  const headerActions = useMemo(
    () => prActions.filter((action) => action.slot === "detail-header"),
    [prActions],
  );

  const [stateFilter, setStateFilter] = useState<StateFilter>("open");
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [detail, setDetail] = useState<LoadedPrDetail | null>(null);
  const detailSeqRef = useRef(0);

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
      const seq = detailSeqRef.current + 1;
      detailSeqRef.current = seq;
      void detailAction
        .overlap(async (ctx): Promise<LoadedPrDetail> => {
          const [files, comments, checkRes] = await Promise.all([
            readCap.listPullRequestFiles({ repo: pr.repo, pullNumber: pr.number }, ctx),
            readCap.listPullRequestComments({ repo: pr.repo, pullNumber: pr.number }, ctx),
            pr.headSha.length > 0
              ? readCap.getCommitChecks({ repo: pr.repo, sha: pr.headSha }, ctx)
              : Promise.resolve({ ciState: pr.ciState, checks: pr.checks }),
          ]);
          return {
            key: pr.key,
            files,
            comments,
            checks: checkRes.checks,
            ciState: checkRes.ciState,
          };
        })
        .then((outcome) => {
          if (outcome.kind !== "done" || detailSeqRef.current !== seq) return;
          setDetail(outcome.value);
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

  const statusPillForPr = (pr: GitHubTrackedPullRequest): { label: string; tone: PillTone } => {
    if (pr.merged) return { label: t("statusMerged"), tone: "info" };
    if (pr.state === "closed") return { label: t("statusClosed"), tone: "danger" };
    if (pr.draft) return { label: t("statusDraft"), tone: "muted" };
    return { label: t("statusOpen"), tone: "success" };
  };

  const ciPill = (state: GitHubTrackedPullRequest["ciState"]): { label: string; tone: PillTone } | null => {
    if (state === "success") return { label: t("checksPassed"), tone: "success" };
    if (state === "failure") return { label: t("checksFailed"), tone: "danger" };
    if (state === "pending") return { label: t("checksPending"), tone: "warning" };
    return null;
  };

  const reviewPill = (
    state: GitHubTrackedPullRequest["reviewState"],
  ): { label: string; tone: PillTone } | null => {
    if (state === "approved") return { label: t("reviewApproved"), tone: "success" };
    if (state === "changes_requested") return { label: t("reviewChangesRequested"), tone: "danger" };
    if (state === "commented") return { label: t("reviewCommented"), tone: "muted" };
    return null;
  };

  return (
    <div className={styles.container} data-github-pr-board="">
      <div className={styles.header}>
        <div className={styles.headerTitle}>
          <CallSplitIcon />
          <Stack gap="xSmall">
            <Text>
              <strong>{t("pullRequestsTitle")}</strong>
            </Text>
            {board.syncedAt !== null && (
              <span className={styles.mutedText}>{t("syncedAt", relativeTime(board.syncedAt))}</span>
            )}
          </Stack>
        </div>
        {readCap !== undefined && (
          <Button
            data-github-pr-sync=""
            pending={syncAction.pending}
            onClick={() =>
              void syncAction.run((ctx) =>
                readCap.syncPullRequests(repoFilter === "all" ? {} : { repos: [repoFilter] }, ctx),
              )
            }
          >
            <CloudSyncIcon /> {syncAction.pending ? t("syncingButton") : t("syncButton")}
          </Button>
        )}
      </div>

      <ErrorLine text={syncAction.error} />

      <div className={styles.filterBar}>
        <SegmentedControl.Root
          onValueChange={(values) => {
            const next = values[0] as StateFilter | undefined;
            if (next !== undefined) setStateFilter(next);
          }}
          value={[stateFilter]}
        >
          <SegmentedControl.Item data-github-pr-filter="open" value="open">
            {t("filterOpen")} ({counts.open})
          </SegmentedControl.Item>
          <SegmentedControl.Item data-github-pr-filter="merged" value="merged">
            {t("filterMerged")} ({counts.merged})
          </SegmentedControl.Item>
          <SegmentedControl.Item data-github-pr-filter="closed" value="closed">
            {t("filterClosed")} ({counts.closed})
          </SegmentedControl.Item>
          <SegmentedControl.Item data-github-pr-filter="all" value="all">
            {t("filterAll")} ({counts.all})
          </SegmentedControl.Item>
        </SegmentedControl.Root>

        {repos.length > 0 && (
          <div className={styles.repoFilters}>
            <Button
              hierarchy={repoFilter === "all" ? "secondary" : "tertiary"}
              onClick={() => setRepoFilter("all")}
            >
              {t("allRepos")}
            </Button>
            {repos.map((repo) => (
              <Button
                key={repo}
                hierarchy={repoFilter === repo ? "secondary" : "tertiary"}
                onClick={() => setRepoFilter(repo)}
              >
                {shortRepo(repo)}
              </Button>
            ))}
          </div>
        )}
      </div>

      {filteredPrs.length === 0 ? (
        <EmptyState.Root data-github-pr-empty="">
          <EmptyState.Body>
            <EmptyState.Copy>
              <EmptyState.Description>{t("noPrs")}</EmptyState.Description>
            </EmptyState.Copy>
            {readCap !== undefined && board.syncedAt === null && (
              <EmptyState.Actions>
                <Button
                  pending={syncAction.pending}
                  onClick={() =>
                    void syncAction.run((ctx) =>
                      readCap.syncPullRequests(repoFilter === "all" ? {} : { repos: [repoFilter] }, ctx),
                    )
                  }
                >
                  <CloudSyncIcon /> {syncAction.pending ? t("syncingButton") : t("syncButton")}
                </Button>
              </EmptyState.Actions>
            )}
          </EmptyState.Body>
        </EmptyState.Root>
      ) : (
        <div className={narrow ? `${styles.grid} ${styles.gridNarrow}` : styles.grid}>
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
                  className={isSelected ? `${styles.prCard} ${styles.prCardSelected}` : styles.prCard}
                >
                  <div className={styles.prCardMeta}>
                    <span className={styles.mutedText}>
                      {shortRepo(pr.repo)}#{pr.number}
                    </span>
                    <span className={styles.mutedText}>{relativeTime(pr.updatedAt)}</span>
                  </div>
                  <div className={styles.prCardTitle}>{pr.title}</div>
                  <div className={styles.pillRow}>
                    <span className={pillClass(status.tone)}>{status.label}</span>
                    {ci !== null && <span className={pillClass(ci.tone)}>{ci.label}</span>}
                    {rev !== null && <span className={pillClass(rev.tone)}>{rev.label}</span>}
                  </div>
                  <div className={styles.mutedText}>
                    @{pr.authorLogin} · <code>{pr.headRef}</code> → <code>{pr.baseRef}</code>
                  </div>
                </button>
              );
            })}
          </Stack>

          {selectedPr === null ? (
            <EmptyState.Root>
              <EmptyState.Body>
                <EmptyState.Copy>
                  <EmptyState.Description>{t("selectPrHint")}</EmptyState.Description>
                </EmptyState.Copy>
              </EmptyState.Body>
            </EmptyState.Root>
          ) : (
            <div className={styles.detailPane} data-github-pr-detail={selectedPr.key}>
              <div className={styles.detailHeader}>
                <Stack gap="xSmall" data-selectable="">
                  <span className={styles.mutedText}>
                    {selectedPr.repo}#{selectedPr.number} · @{selectedPr.authorLogin}
                  </span>
                  <Text>
                    <strong>{selectedPr.title}</strong>
                  </Text>
                  <span className={styles.mutedText}>
                    <code>{selectedPr.headRef}</code> → <code>{selectedPr.baseRef}</code> (
                    <code>{selectedPr.headSha.slice(0, 8)}</code>)
                  </span>
                </Stack>
                <div className={styles.detailActions}>
                  {headerActions.map((action) => {
                    const ActionComponent = action.component;
                    return (
                      <PrActionBoundary
                        code={[ActionComponent, selectedPr.key]}
                        key={action.part}
                        part={action.part}
                      >
                        <ActionComponent
                          onRefreshPr={() => loadPrDetails(selectedPr)}
                          pr={selectedPr}
                          workspace={workspace}
                        />
                      </PrActionBoundary>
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
                    className={styles.externalLink}
                  >
                    {t("openOnGitHub")} ↗
                  </a>
                </div>
              </div>

              <ErrorLine text={detailAction.error} />

              <section className={styles.section} data-selectable="">
                <div className={styles.sectionTitle}>{t("checksHeading")}</div>
                {shownChecks.length === 0 ? (
                  <span className={styles.mutedText}>{t("noChecks")}</span>
                ) : (
                  <Stack gap="xSmall">
                    {shownChecks.map((check) => (
                      <div key={`${check.name}:${check.status}`} className={styles.checkRow}>
                        <span className={styles.checkLabel}>
                          {check.status === "success" ? (
                            <span className={styles.iconSuccess}>
                              <CheckIcon />
                            </span>
                          ) : check.status === "failure" ? (
                            <span className={styles.iconDanger}>
                              <ErrorIcon />
                            </span>
                          ) : (
                            <span
                              className={
                                check.status === "pending"
                                  ? `${styles.checkDot} ${styles.checkDotPending}`
                                  : styles.checkDot
                              }
                            />
                          )}
                          <strong>{check.name}</strong>
                        </span>
                        <span className={`${styles.mutedText} ${styles.checkDescription}`}>
                          {check.description}
                        </span>
                        {check.targetUrl !== null && (
                          <a href={check.targetUrl} target="_blank" rel="noreferrer" className={styles.mutedText}>
                            {t("detailsLink")} ↗
                          </a>
                        )}
                      </div>
                    ))}
                  </Stack>
                )}
              </section>

              <section className={styles.section} data-selectable="">
                <div className={styles.sectionTitle}>
                  {t("filesHeading")} {activeDetail !== null ? `(${activeDetail.files.length})` : ""}
                </div>
                {activeDetail === null ? (
                  <Stack direction="row" align="center" gap="xSmall">
                    <WorkingMark working />
                    <span className={styles.mutedText}>{t("loadingFiles")}</span>
                  </Stack>
                ) : (
                  <Stack gap="xSmall">
                    {activeDetail.files.map((file) => (
                      <div key={file.filename} className={styles.fileRow}>
                        <code className={styles.fileName}>{file.filename}</code>
                        <span className={styles.additions}>+{file.additions}</span>
                        <span className={styles.deletions}>-{file.deletions}</span>
                      </div>
                    ))}
                  </Stack>
                )}
              </section>

              <section className={styles.section} data-selectable="">
                <div className={styles.sectionTitle}>
                  {t("commentsHeading")} {activeDetail !== null ? `(${activeDetail.comments.length})` : ""}
                </div>
                {activeDetail === null ? (
                  <Stack direction="row" align="center" gap="xSmall">
                    <WorkingMark working />
                    <span className={styles.mutedText}>{t("loadingComments")}</span>
                  </Stack>
                ) : activeDetail.comments.length === 0 ? (
                  <span className={styles.mutedText}>{t("noComments")}</span>
                ) : (
                  <Stack gap="xSmall">
                    {activeDetail.comments.map((comment) => (
                      <div key={`${comment.kind}-${comment.id}`} className={styles.commentBox}>
                        <div className={styles.commentHeader}>
                          <strong>@{comment.authorLogin}</strong>
                          <span className={styles.mutedText}>
                            {comment.path !== null
                              ? `${comment.path}${comment.line !== null ? `:${comment.line}` : ""}`
                              : comment.kind}
                          </span>
                        </div>
                        <div className={styles.commentBody}>{comment.body}</div>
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
