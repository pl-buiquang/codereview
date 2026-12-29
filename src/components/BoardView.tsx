import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { toast } from "../lib/toast";
import { timeAgo } from "../lib/timeAgo";
import { confirmDialog } from "../lib/confirm";
import {
  BOARD_BADGE_KIND_OPTIONS,
  DEFAULT_BOARD_BADGE_KINDS,
  parseRepoBasePaths,
  useAiDisabledReason,
  useSettingsStore,
} from "../lib/settings";
import { useSyncNow, useSyncScope } from "../lib/sync";
import { findRepoByFullName } from "../lib/repoLabel";
import { useUIStore } from "../store";
import { useBoardBadgeCards } from "../lib/boardCounts";
import { useRefetchOnActivate } from "../lib/useRefetchOnActivate";
import type { BoardCard as BoardCardT, BoardLane, BoardMetaKind, AgentSession } from "../lib/types";
import {
  BoardCard,
  type CardHandlers,
  cardIsUntagged,
  cardTags,
  ciStatus,
  MERGE_FACET_LABEL,
  mergeFacets,
  prStatus,
  prStatusLabel,
} from "./BoardCard";
import { KebabMenu } from "./KebabMenu";
import { RepoName } from "./RepoName";
import { TagFilter } from "./TagFilter";
import { FilterList, FilterRail, MultiFilterList } from "./RailFilters";
import { TrackPrDialog } from "./TrackPrDialog";
import { BoardOverviewPane } from "./BoardOverviewPane";
import { BoardMonitorPane } from "./BoardMonitorPane";
import { Icon } from "./icons";
import { SyncButton } from "./SyncButton";
import { LANES, STATUS_ORDER, matchesQuery, stackKey } from "../lib/boardList";
import { BoardListView } from "./BoardListView";
import { BatchRoutineModal } from "./routines/BatchRoutineModal";
import { batchItemsFor, runBoardBatch } from "../lib/boardBatch";
import { boardFiltersText, usePublishWorkspaceView, type BoardViewState } from "../lib/workspaceChat";
import { WorkspaceChatButton, WorkspaceChatDrawer } from "./WorkspaceChatDrawer";

const CI_ORDER: Record<string, number> = {
  failure: 0,
  error: 1,
  pending: 2,
  expected: 3,
  success: 4,
};

function invalidateBoard(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ["board"] });
}

export function BoardView() {
  const queryClient = useQueryClient();
  const openReviewTab = useUIStore((s) => s.openReview);
  const homeActive = useUIStore((s) => s.activeTabId === "home");
  const openRepo = useUIStore((s) => s.openRepo);
  const collapsedLanes = useUIStore((s) => s.collapsedLanes);
  const toggleLane = useUIStore((s) => s.toggleLane);
  const repoBasePaths = useSettingsStore((s) => s.repoBasePaths);
  const onHome = useUIStore((s) => s.activeTabId === "home" && s.homeRepoId == null);
  const defaultTerminal = useSettingsStore((s) => s.defaultTerminal);
  const tmuxTarget = useSettingsStore((s) => s.tmuxTarget);
  const tmuxSessionName = useSettingsStore((s) => s.tmuxSessionName);
  const filters = useUIStore((s) => s.boardFilters);
  const setBoardFilters = useUIStore((s) => s.setBoardFilters);
  const { repos: repoFilter, authors: authorFilter, status: statusFilter, ci: ciFilter, merge: mergeFilter, needsAction, stack: stackFilter, tags: tagFilter, untagged: untaggedFilter, excludeTags: tagExclude } = filters;
  const setRepoFilter = (repos: string[]) => setBoardFilters({ repos });
  const setAuthorFilter = (authors: string[]) => setBoardFilters({ authors });
  const setStatusFilter = (status: string | null) => setBoardFilters({ status });
  const setCiFilter = (ci: string | null) => setBoardFilters({ ci });
  const setMergeFilter = (merge: string | null) => setBoardFilters({ merge });
  const setNeedsAction = (needsAction: boolean) => setBoardFilters({ needsAction });
  const setStackFilter = (stack: string | null) => setBoardFilters({ stack });
  const setTagFilter = (tags: string[]) => setBoardFilters({ tags });
  const setTagExclude = (excludeTags: string[]) => setBoardFilters({ excludeTags });
  const setUntaggedFilter = (untagged: boolean) => setBoardFilters({ untagged });
  const [addingLane, setAddingLane] = useState<BoardLane | null>(null);
  const [addValue, setAddValue] = useState("");
  const [showTrackDialog, setShowTrackDialog] = useState(false);
  const overviewOpen = useSettingsStore((s) => s.boardOverviewOpen);
  const setOverviewOpen = useSettingsStore((s) => s.setBoardOverviewOpen);
  const archiveDays = useSettingsStore((s) => s.boardArchiveDays);
  const countDone = useSettingsStore((s) => s.boardCountDone);
  const archiveAgeLabel = archiveDays === 1 ? "1 day" : `${archiveDays} days`;
  const monitorOn = useSettingsStore((s) => s.boardMonitor);
  const monitorLogOpen = useSettingsStore((s) => s.boardMonitorLogOpen);
  const setMonitorLogOpen = useSettingsStore((s) => s.setBoardMonitorLogOpen);
  const setMonitorOn = useSettingsStore((s) => s.setBoardMonitor);
  const monitorIntervalMin = useSettingsStore((s) => s.boardMonitorIntervalMin);
  const [batchPending, setBatchPending] = useState(false);
  const viewMode = useSettingsStore((s) => s.boardViewMode);
  const setViewMode = useSettingsStore((s) => s.setBoardViewMode);
  const listIncludeDone = useSettingsStore((s) => s.boardListIncludeDone);
  const chatIncludeDone = useSettingsStore((s) => s.workspaceChatIncludeDone);
  const listQuery = useUIStore((s) => s.boardListQuery);
  const setListQuery = useUIStore((s) => s.setBoardListQuery);
  const [listSelectedIds, setListSelectedIds] = useState<string[] | null>(null);
  const [batchRoutineCards, setBatchRoutineCards] = useState<BoardCardT[] | null>(null);
  const aiOff = useAiDisabledReason();

  const boardQuery = useQuery({ queryKey: ["board"], queryFn: api.boardList });
  const badgeCards = useBoardBadgeCards();
  const snoozes = useSettingsStore((s) => s.boardSnoozes);
  const includeSnoozed = useSettingsStore((s) => s.boardNeedsActionSnoozed);
  const badgeKinds = useSettingsStore((s) => s.boardBadgeKinds);
  const tagsQuery = useQuery({ queryKey: ["board-meta-tags"], queryFn: api.boardMetaTags });
  const repositoriesQuery = useQuery({ queryKey: ["repositories"], queryFn: api.listRepositories });
  const lastRefreshQuery = useQuery({ queryKey: ["board-last-refresh"], queryFn: api.boardLastRefreshAt });
  const lastRefresh = lastRefreshQuery.data;
  const liveSessionsQuery = useQuery({
    queryKey: ["claude-sessions", 0],
    queryFn: () => api.listClaudeSessions(0, ""),
    refetchInterval: homeActive ? 15_000 : false,
    refetchOnWindowFocus: true,
  });
  useRefetchOnActivate(homeActive, liveSessionsQuery.refetch);
  const focusableByCard = useMemo(() => {
    const byId = new Map((liveSessionsQuery.data?.sessions ?? []).map((s) => [s.session_id, s]));
    const out = new Map<string, AgentSession[]>();
    for (const link of liveSessionsQuery.data?.card_sessions ?? []) {
      const s = byId.get(link.session_id);
      if (!s || (s.focus !== "ready" && s.agent_view?.focus !== "ready")) continue;
      out.set(link.card_id, [...(out.get(link.card_id) ?? []), s]);
    }
    return out;
  }, [liveSessionsQuery.data]);

  const openCardRepo = (repo: string) => {
    const match = findRepoByFullName(repositoriesQuery.data ?? [], repo);
    if (match) openRepo(match.id);
    else {
      api.openUrl(`https://github.com/${repo}`).catch(onErr);
      toast.warning("Repository not added locally — opened on GitHub instead");
    }
  };

  const invalidate = () => invalidateBoard(queryClient);
  const onErr = (e: unknown) => toast.error(String(e));

  const sync = useSyncNow("board");

  const track = useMutation({ mutationFn: (reference: string) => api.boardTrack(reference), onSuccess: invalidate, onError: onErr });
  const discard = useMutation({ mutationFn: (cardId: string) => api.boardDiscard(cardId), onSuccess: invalidate, onError: onErr });
  const prSetAutoMerge = useMutation({
    mutationFn: ({ cardId, enable }: { cardId: string; enable: boolean }) => api.boardPrSetAutoMerge(cardId, enable),
    onSuccess: (_, { enable }) => {
      invalidate();
      toast.success(enable ? "Auto-merge enabled" : "Auto-merge disabled");
    },
    onError: (e) => toast.error(`Auto-merge failed:\n${String(e)}`),
  });
  const prSquashMerge = useMutation({
    mutationFn: ({ cardId }: { cardId: string }) => api.boardPrSquashMerge(cardId),
    onSuccess: () => {
      invalidate();
      toast.success("Squash merged");
    },
    onError: (e) => toast.error(`Merge failed:\n${String(e)}`),
  });
  const prSetDraft = useMutation({
    mutationFn: ({ cardId, draft }: { cardId: string; draft: boolean }) => api.boardPrSetDraft(cardId, draft),
    onSuccess: (_, { draft }) => {
      invalidate();
      toast.success(draft ? "Converted to draft" : "Marked ready for review");
    },
    onError: onErr,
  });
  const prUpdateBranch = useMutation({
    mutationFn: ({ cardId, rebase }: { cardId: string; rebase: boolean }) => api.boardPrUpdateBranch(cardId, rebase),
    onSuccess: (_, { rebase }) => {
      invalidate();
      toast.success(rebase ? "Branch rebased" : "Branch updated");
    },
    onError: (e) => toast.error(`Update branch failed:\n${String(e)}`),
  });
  const prRebaseStack = useMutation({
    mutationFn: async ({ cardId }: { cardId: string }) => {
      const preview = await api.boardStackRebasePreview(cardId);
      if (!preview.ok) {
        await confirmDialog({
          title: "Can't rebase this stack locally",
          message: preview.reasons.join("\n"),
          confirmLabel: "OK",
          cancelLabel: "Close",
        });
        return null;
      }
      if (preview.noop) {
        toast.info("Stack is already up to date");
        return null;
      }
      const lines = preview.branches.map(
        (b) =>
          `#${b.number} ${b.branch}: ${b.changed ? `${b.commits} commit${b.commits === 1 ? "" : "s"} replayed` : "unchanged"}` +
          (b.changed && b.local.kind === "worktree" ? " (worktree updated)" : ""),
      );
      const ok = await confirmDialog({
        title: `Rebase stack onto ${preview.trunk}`,
        message: `${lines.join("\n")}\n\nForce-pushes every changed branch in one atomic push.`,
        confirmLabel: "Rebase and push",
      });
      return ok ? api.boardStackRebase(cardId) : null;
    },
    onSuccess: (res) => {
      if (!res) return;
      invalidate();
      const { pushed, skipped_local } = res.report;
      (skipped_local.length ? toast.warning : toast.success)(
        `Rebased ${pushed.length} branch${pushed.length === 1 ? "" : "es"}` +
          (skipped_local.length ? `\nLeft local copy of ${skipped_local.join(", ")} (changed meanwhile) — Resync it from Worktrees` : ""),
      );
    },
    onError: (e) => toast.error(`Rebase stack failed:\n${String(e)}`),
  });
  const prRerunCi = useMutation({
    mutationFn: ({ cardId, failedOnly }: { cardId: string; failedOnly: boolean }) => api.boardPrRerunCi(cardId, failedOnly),
    onSuccess: (n) => {
      invalidate();
      toast.success(`Re-ran ${n} workflow ${n === 1 ? "run" : "runs"}`);
    },
    onError: (e) => toast.error(`Re-run failed:\n${String(e)}`),
  });
  const prActionCardId =
    (prSetAutoMerge.isPending && prSetAutoMerge.variables?.cardId) ||
    (prSquashMerge.isPending && prSquashMerge.variables?.cardId) ||
    (prSetDraft.isPending && prSetDraft.variables?.cardId) ||
    (prUpdateBranch.isPending && prUpdateBranch.variables?.cardId) ||
    (prRerunCi.isPending && prRerunCi.variables?.cardId) ||
    (prRebaseStack.isPending && prRebaseStack.variables?.cardId) ||
    null;
  const linkPr = useMutation({
    mutationFn: ({ issueId, reference }: { issueId: string; reference: string }) => api.boardLinkPr(issueId, reference),
    onSuccess: invalidate,
    onError: onErr,
  });
  const unlink = useMutation({
    mutationFn: ({ issueId, prId }: { issueId: string; prId: string }) => api.boardUnlink(issueId, prId),
    onSuccess: invalidate,
    onError: onErr,
  });
  const archiveDone = useMutation({
    mutationFn: () => api.boardArchiveDone(archiveDays),
    onSuccess: (n) => {
      invalidate();
      toast.info(n === 1 ? "Archived 1 card" : `Archived ${n} cards`);
    },
    onError: onErr,
  });
  const openReview = useMutation({
    mutationFn: (cardId: string) => api.boardOpenReview(cardId, parseRepoBasePaths(repoBasePaths)),
    onSuccess: (review) => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      openReviewTab(review.id);
    },
    onError: (e) => toast.error(`Could not open review:\n${String(e)}`),
  });
  const openVscode = useMutation({
    mutationFn: (cardId: string) => api.boardOpenVscode(cardId, parseRepoBasePaths(repoBasePaths)),
    onSuccess: invalidate,
    onError: (e) => toast.error(`Could not open VSCode:\n${String(e)}`),
  });
  const focusSession = useMutation({
    mutationFn: api.focusClaudeSession,
    onError: (e) => toast.error(`Could not focus terminal:\n${String(e)}`),
  });
  const openShell = useMutation({
    mutationFn: (cardId: string) => api.boardOpenShell(cardId, defaultTerminal, tmuxTarget, tmuxSessionName, parseRepoBasePaths(repoBasePaths)),
    onSuccess: invalidate,
    onError: (e) => toast.error(`Could not open terminal:\n${String(e)}`),
  });
  const openAgent = useMutation({
    mutationFn: ({ cardId, harness }: { cardId: string; harness?: string }) =>
      api.boardOpenAgent(cardId, defaultTerminal, tmuxTarget, tmuxSessionName, parseRepoBasePaths(repoBasePaths), harness ?? null),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["claude-sessions"] });
    },
    onError: (e) => toast.error(`Could not open agent session:\n${String(e)}`),
  });
  const openIssueAgent = useMutation({
    mutationFn: ({ cardId, harness }: { cardId: string; harness?: string }) =>
      api.boardOpenIssueAgent(cardId, defaultTerminal, tmuxTarget, tmuxSessionName, harness ?? null),
    onSuccess: (note) => {
      if (note) toast.info(note);
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["claude-sessions"] });
    },
    onError: (e) => toast.error(`Could not open agent session:\n${String(e)}`),
  });
  const metaAdd = useMutation({
    mutationFn: (args: { cardId: string; kind: BoardMetaKind; value: string; tag: string | null; label: string | null }) =>
      api.boardMetaAdd(args),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["board-meta-tags"] });
    },
    onError: onErr,
  });
  const metaDelete = useMutation({ mutationFn: (id: number) => api.boardMetaDelete(id), onSuccess: invalidate, onError: onErr });

  const allCards = useMemo(() => (boardQuery.data ?? []).filter((c) => c.lane != null), [boardQuery.data]);

  const { repoEntries, authorEntries, statusEntries, ciEntries, mergeEntries, stackEntries, tagEntries } = useMemo(() => {
    const repo = new Map<string, number>();
    const author = new Map<string, number>();
    const status = new Map<string, number>();
    const ci = new Map<string, number>();
    const tag = new Map<string, number>();
    const merge = new Map<string, number>();
    const stack = new Map<string, number>();
    const activeStacks = new Set<string>();
    for (const c of allCards) {
      const sk = stackKey(c);
      if (sk) {
        stack.set(sk, (stack.get(sk) ?? 0) + 1);
        if (c.lane !== "done") activeStacks.add(sk);
      }
      for (const f of mergeFacets(c)) merge.set(f, (merge.get(f) ?? 0) + 1);
      repo.set(c.repo, (repo.get(c.repo) ?? 0) + 1);
      if (c.author_login) author.set(c.author_login, (author.get(c.author_login) ?? 0) + 1);
      const s = prStatus(c);
      if (s) status.set(s, (status.get(s) ?? 0) + 1);
      const ciS = ciStatus(c);
      if (ciS) ci.set(ciS, (ci.get(ciS) ?? 0) + 1);
      for (const t of cardTags(c)) tag.set(t, (tag.get(t) ?? 0) + 1);
    }
    const byCount = (a: [string, number], b: [string, number]) => b[1] - a[1] || a[0].localeCompare(b[0]);
    const byStatusOrder = (a: [string, number], b: [string, number]) =>
      (STATUS_ORDER[a[0]] ?? 99) - (STATUS_ORDER[b[0]] ?? 99);
    const byCiOrder = (a: [string, number], b: [string, number]) =>
      (CI_ORDER[a[0]] ?? 99) - (CI_ORDER[b[0]] ?? 99);
    return {
      repoEntries: [...repo.entries()].sort(byCount),
      authorEntries: [...author.entries()].sort(byCount),
      statusEntries: [...status.entries()].sort(byStatusOrder),
      ciEntries: [...ci.entries()].sort(byCiOrder),
      mergeEntries: Object.keys(MERGE_FACET_LABEL)
        .filter((k) => merge.has(k))
        .map((k): [string, number] => [k, merge.get(k)!]),
      stackEntries: [...stack.entries()].filter(([k]) => activeStacks.has(k)).sort(byCount),
      tagEntries: [...tag.entries()].sort(byCount),
    };
  }, [allCards]);

  const effRepos = repoFilter.filter((r) => allCards.some((c) => c.repo === r));
  const effAuthors = authorFilter.filter((a) => allCards.some((c) => c.author_login === a));
  const effStatus = statusFilter && allCards.some((c) => prStatus(c) === statusFilter) ? statusFilter : null;
  const effCi = ciFilter && allCards.some((c) => ciStatus(c) === ciFilter) ? ciFilter : null;
  const effMerge = mergeFilter && allCards.some((c) => mergeFacets(c).includes(mergeFilter)) ? mergeFilter : null;
  const effStack = stackFilter && stackEntries.some(([k]) => k === stackFilter) ? stackFilter : null;
  const availableTags = new Set(tagEntries.map(([t]) => t));
  const effTags = tagFilter.filter((t) => availableTags.has(t));
  const effExcludeTags = tagExclude.filter((t) => availableTags.has(t));
  const anyUntagged = allCards.some(cardIsUntagged);
  const effUntagged = untaggedFilter && anyUntagged;

  // Same set as the sidebar badge; snoozed cards only count when the setting includes them.
  const needsActionCard = (c: BoardCardT) =>
    badgeCards.has(c.id) && (includeSnoozed || !((snoozes[c.id] ?? 0) > Date.now()));
  const needsActionCount = allCards.filter((c) => c.lane !== "done" && needsActionCard(c)).length;

  const enabledKinds = BOARD_BADGE_KIND_OPTIONS.filter((o) => badgeKinds[o.kind] ?? DEFAULT_BOARD_BADGE_KINDS[o.kind]);
  const needsActionTitle = [
    needsAction
      ? "Showing only open cards that need your action (same set as the sidebar Board badge). Click to show all."
      : "Show only open cards that need your action (same set as the sidebar Board badge):",
    ...(enabledKinds.length > 0 ? enabledKinds.map((o) => `• ${o.label}: ${o.hint}`) : ["• no reason enabled"]),
    includeSnoozed ? "Snoozed cards are included." : "Snoozed cards are left out.",
    "Change the reasons in Settings › Board.",
  ].join("\n");

  const matches = (c: BoardCardT, skip?: "repo" | "author" | "status" | "ci" | "merge" | "stack" | "tags") => {
    if (skip !== "repo" && effRepos.length > 0 && !effRepos.includes(c.repo)) return false;
    if (skip !== "author" && effAuthors.length > 0 && !effAuthors.includes(c.author_login ?? "")) return false;
    if (skip !== "status" && effStatus && prStatus(c) !== effStatus) return false;
    if (skip !== "ci" && effCi && ciStatus(c) !== effCi) return false;
    if (skip !== "merge" && effMerge && !mergeFacets(c).includes(effMerge)) return false;
    if (needsAction && !needsActionCard(c)) return false;
    if (skip !== "stack" && effStack && stackKey(c) !== effStack) return false;
    if (
      skip !== "tags" &&
      (effTags.length > 0 || effUntagged) &&
      !(effUntagged && cardIsUntagged(c)) &&
      !cardTags(c).some((t) => effTags.includes(t))
    )
      return false;
    if (effExcludeTags.length > 0 && cardTags(c).some((t) => effExcludeTags.includes(t))) return false;
    return true;
  };
  const filtered = allCards.filter((c) => matches(c));
  const listCards =
    viewMode === "list" ? filtered.filter((c) => (listIncludeDone || c.lane !== "done") && matchesQuery(c, listQuery)) : filtered;
  const visibleIds = new Set(listCards.map((c) => c.id));
  const listSelecting = listSelectedIds != null;
  const listSelectedSet = new Set(listSelectedIds ?? []);
  const listSelection = listSelecting ? listCards.filter((c) => listSelectedSet.has(c.id)) : listCards;
  const listScope = listSelecting ? "selected cards" : "listed cards";
  const visibleIdList = [...visibleIds];
  useSyncScope("board", onHome, visibleIdList);
  const chatState: BoardViewState = {
    filters,
    query: viewMode === "list" ? listQuery : "",
    viewMode,
    includeDone: listIncludeDone,
    chatIncludeDone,
    selectedIds: viewMode === "list" && listSelecting ? [...listSelectedSet].sort() : null,
  };
  usePublishWorkspaceView(
    "board",
    onHome,
    chatState,
    boardFiltersText(chatState, listSelecting ? listSelectedSet.size : 0),
    listCards
      .filter((c) => chatIncludeDone || c.lane !== "done" || (listSelecting && listSelectedSet.has(c.id)))
      .map((c) => ({
      key: `${c.type}:${c.repo}#${c.number}`,
      kind: c.type,
      ref: `${c.repo}#${c.number}`,
      title: c.title,
      url: c.url,
      selected: listSelecting && listSelectedSet.has(c.id),
      detail: c.lane ? `lane: ${c.lane}` : null,
    })),
  );

  // Each facet counts cards matching every other active filter, so its own options stay comparable.
  const facetCounts = (skip: "repo" | "author" | "status" | "ci" | "merge" | "stack" | "tags", keysOf: (c: BoardCardT) => (string | null | undefined)[]) => {
    const m = new Map<string, number>();
    for (const c of allCards) {
      if (!countDone && c.lane === "done") continue;
      if (!matches(c, skip)) continue;
      for (const k of keysOf(c)) if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const withCounts = (entries: [string, number][], counts: Map<string, number>): [string, number][] =>
    entries.map(([k]) => [k, counts.get(k) ?? 0]);
  const repoShown = withCounts(repoEntries, facetCounts("repo", (c) => [c.repo]));
  const authorShown = withCounts(authorEntries, facetCounts("author", (c) => [c.author_login]));
  const statusShown = withCounts(statusEntries, facetCounts("status", (c) => [prStatus(c)]));
  const ciShown = withCounts(ciEntries, facetCounts("ci", (c) => [ciStatus(c)]));
  const mergeShown = withCounts(mergeEntries, facetCounts("merge", mergeFacets));
  const stackShown = withCounts(stackEntries, facetCounts("stack", (c) => [stackKey(c)]));
  const tagsShown = withCounts(tagEntries, facetCounts("tags", cardTags));
  const untaggedCount = facetCounts("tags", (c) => [cardIsUntagged(c) ? "untagged" : null]).get("untagged") ?? 0;

  const byLane = useMemo(() => {
    const m = new Map<BoardLane, BoardCardT[]>();
    for (const lane of LANES) m.set(lane.key, []);
    for (const c of filtered) {
      if (c.lane) m.get(c.lane as BoardLane)?.push(c);
    }
    const byRecent = (a: BoardCardT, b: BoardCardT) => b.updated_at.localeCompare(a.updated_at);
    const byStackPosition = (a: BoardCardT, b: BoardCardT) =>
      (a.stack_position ?? 0) - (b.stack_position ?? 0) || byRecent(a, b);
    for (const list of m.values()) list.sort(effStack ? byStackPosition : byRecent);
    return m;
  }, [filtered, effStack]);

  const busy = track.isPending || discard.isPending || linkPr.isPending || unlink.isPending || metaAdd.isPending || metaDelete.isPending;
  const tags = tagsQuery.data ?? [];

  const cardProps = (card: BoardCardT): CardHandlers => {
    const reviewable = card.type === "pr" && card.lane !== "backlog";
    return {
      busy,
      reviewBusy: openReview.isPending,
      vscodeBusy: openVscode.isPending,
      onOpenGh: () => api.openUrl(card.url).catch(onErr),
      onOpenRepo: () => openCardRepo(card.repo),
      onDiscard: () => discard.mutate(card.id),
      onLinkPr: card.type === "issue" ? (reference) => linkPr.mutate({ issueId: card.id, reference }) : null,
      onUnlink: card.type === "issue" ? (prId) => unlink.mutate({ issueId: card.id, prId }) : null,
      onOpenReview: reviewable ? () => openReview.mutate(card.id) : null,
      onOpenVscode: reviewable ? () => openVscode.mutate(card.id) : null,
      terminal: reviewable
        ? {
            sessions: focusableByCard.get(card.id) ?? [],
            busy: openShell.isPending || openAgent.isPending || focusSession.isPending,
            onFocus: (id) => focusSession.mutate(id),
            onOpenShell: () => openShell.mutate(card.id),
            onOpenAgent: (harness) => openAgent.mutate({ cardId: card.id, harness }),
          }
        : card.type === "issue"
          ? {
              sessions: focusableByCard.get(card.id) ?? [],
              busy: openIssueAgent.isPending || focusSession.isPending,
              onFocus: (id) => focusSession.mutate(id),
              onOpenAgent: (harness) => openIssueAgent.mutate({ cardId: card.id, harness }),
            }
          : null,
      onAddMeta: (args) => metaAdd.mutate({ cardId: card.id, ...args }),
      onDeleteMeta: (id) => metaDelete.mutate(id),
      onFilterStack: stackKey(card) ? () => setStackFilter(stackKey(card)) : undefined,
      prActions:
        card.type === "pr"
          ? {
              busy: prActionCardId === card.id,
              onSetAutoMerge: (enable) => prSetAutoMerge.mutate({ cardId: card.id, enable }),
              onSquashMerge: () => prSquashMerge.mutate({ cardId: card.id }),
              onSetDraft: (draft) => prSetDraft.mutate({ cardId: card.id, draft }),
              onUpdateBranch: (rebase) => prUpdateBranch.mutate({ cardId: card.id, rebase }),
              onRebaseStack: () => prRebaseStack.mutate({ cardId: card.id }),
              onRerunCi: (failedOnly) => prRerunCi.mutate({ cardId: card.id, failedOnly }),
            }
          : null,
    };
  };

  const submitAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const v = addValue.trim();
    if (!v) return;
    track.mutate(v, { onSuccess: () => setAddValue("") });
    setAddingLane(null);
  };

  const openCards = filtered.filter((c) => c.state === "open");
  const runBatch = async (
    cards: BoardCardT[],
    fn: (c: BoardCardT) => Promise<unknown>,
    label: string,
    scope: string,
    scopeCount: number,
  ) => {
    if (batchPending) return;
    setBatchPending(true);
    try {
      await runBoardBatch(cards, fn, label, scope, scopeCount);
    } finally {
      setBatchPending(false);
      invalidate();
    }
  };
  const batchItems = batchItemsFor(openCards);

  const routineItem = (cards: BoardCardT[], scope: string) => (close: () => void) => (
    <>
      <hr className="btn-split-menu-separator" />
      <button
        role="menuitem"
        disabled={aiOff != null || cards.length === 0}
        title={aiOff ?? `Run one routine on every ${scope.replace(/s$/, "")} it fits`}
        onClick={() => {
          close();
          setBatchRoutineCards(cards);
        }}
      >
        Run routine… ({cards.length})
      </button>
    </>
  );

  const batchMenu = (
    title: string,
    label: string,
    items: ReturnType<typeof batchItemsFor>,
    scope: string,
    scopeCount: number,
    extra?: (close: () => void) => React.ReactNode,
  ) => (
    <KebabMenu title={title} label={label} disabled={batchPending || scopeCount === 0}>
      {(close) => (
        <>
          {items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              disabled={item.cards.length === 0}
              title={item.cards.length === 0 ? `No ${scope.replace(/s$/, "")} is eligible` : undefined}
              onClick={() => {
                close();
                runBatch(item.cards, item.fn, item.label, scope, scopeCount);
              }}
            >
              {item.label} ({item.cards.length})
            </button>
          ))}
          {extra?.(close)}
        </>
      )}
    </KebabMenu>
  );

  const confirmArchive = async () => {
    if (
      await confirmDialog({
        title: "Archive done cards",
        message: `Permanently archive Done cards whose PR closed or merged more than ${archiveAgeLabel} ago?`,
        confirmLabel: "Archive",
      })
    ) {
      archiveDone.mutate();
    }
  };

  return (
    <div className="ws-chat-split">
    <section className="cr-main">
      <header className="cr-pagehead">
        <div className="board-pagehead-title">
          <h1 className="cr-h1">Board</h1>
        </div>
        <div className="seg board-view-toggle" role="group" aria-label="Board view">
          <button
            className={`seg-item${viewMode === "kanban" ? " on" : ""}`}
            aria-pressed={viewMode === "kanban"}
            title="Kanban view (⌘L to switch)"
            aria-label="Kanban view"
            onClick={() => setViewMode("kanban")}
          >
            <Icon name="board" size={14} />
          </button>
          <button
            className={`seg-item${viewMode === "list" ? " on" : ""}`}
            aria-pressed={viewMode === "list"}
            title="List view (⌘L to switch)"
            aria-label="List view"
            onClick={() => setViewMode("list")}
          >
            <Icon name="menu" size={14} />
          </button>
        </div>
        <div className="cr-spacer" />
        <div className="inbox-head-actions">
          <div className="inbox-head-buttons">
            <button
              className={`btn${overviewOpen ? " active" : ""}`}
              onClick={() => setOverviewOpen(!overviewOpen)}
              title={overviewOpen ? "Hide AI overview" : "Show AI overview"}
            >
              <Icon name="bot" size={13} /> AI Overview
            </button>
            <button
              className={`btn${needsAction ? " active" : ""}`}
              onClick={() => setNeedsAction(!needsAction)}
              title={needsActionTitle}
            >
              <Icon name="flame" size={13} /> Needs action ({needsActionCount})
            </button>
            <button
              className={`btn${monitorOn ? " active" : ""}`}
              onClick={() => {
                if (monitorOn) {
                  setMonitorLogOpen(!monitorLogOpen);
                } else {
                  setMonitorOn(true);
                  setMonitorLogOpen(true);
                }
              }}
              aria-expanded={monitorOn ? monitorLogOpen : undefined}
              title={
                monitorOn
                  ? `Auto-merge monitor on — every ${monitorIntervalMin} min it updates BEHIND branches and reruns failed CI on approved PRs with auto-merge. Click to ${monitorLogOpen ? "hide" : "show"} what it has done.`
                  : "Turn on the auto-merge monitor: updates BEHIND branches and reruns failed CI on approved PRs with auto-merge."
              }
            >
              <Icon name="refresh" size={13} /> Auto-merge monitor
              {monitorOn && (
                <Icon name="chev" size={13} style={{ transform: monitorLogOpen ? "rotate(180deg)" : undefined }} />
              )}
            </button>
            {viewMode === "kanban"
              ? batchMenu(
                  "Act on the open cards matching the current filters",
                  `Batch (${openCards.length})`,
                  batchItems,
                  "filtered cards",
                  openCards.length,
                  routineItem(openCards, "filtered cards"),
                )
              : batchMenu(
                  listSelecting
                    ? listSelection.length > 0
                      ? "Act on the selected cards"
                      : "Select cards in the list to act on them"
                    : "Act on every card in the list (select cards to narrow it)",
                  `Batch (${listSelection.length})`,
                  batchItemsFor(listSelection),
                  listScope,
                  listSelection.length,
                  routineItem(listSelection, listScope),
                )}
            <button className="btn" onClick={() => setShowTrackDialog(true)}>
              <Icon name="plus" size={13} /> Track
            </button>
            <SyncButton scope="board" sync={sync} visibleIds={visibleIdList} statusOnly />
            <WorkspaceChatButton page="board" scope="board" />
          </div>
          {lastRefresh && <span className="cr-sub">synced {timeAgo(lastRefresh)}</span>}
        </div>
      </header>

      {overviewOpen && <BoardOverviewPane cards={boardQuery.data ?? []} visibleIds={visibleIds} />}
      {monitorOn && monitorLogOpen && <BoardMonitorPane cards={boardQuery.data ?? []} visibleIds={visibleIds} />}

      <div className="inbox-layout">
        <FilterRail id="board">
          <FilterList
            title="Status"
            entries={statusShown}
            selected={effStatus}
            onSelect={setStatusFilter}
            renderLabel={(k) => <span className="lbl">{prStatusLabel(k)}</span>}
          />
          <FilterList
            title="CI"
            entries={ciShown}
            selected={effCi}
            onSelect={setCiFilter}
            renderLabel={(k) => <span className="lbl">{prStatusLabel(k)}</span>}
          />
          <FilterList
            title="Merge"
            entries={mergeShown}
            selected={effMerge}
            onSelect={setMergeFilter}
            renderLabel={(k) => <span className="lbl">{MERGE_FACET_LABEL[k] ?? k}</span>}
          />
          <MultiFilterList
            title="Repositories"
            entries={repoShown}
            selected={effRepos}
            onChange={setRepoFilter}
            renderLabel={(k) => <RepoName className="lbl ident" name={k} />}
          />
          <MultiFilterList title="Users" entries={authorShown} selected={effAuthors} onChange={setAuthorFilter} />
          <TagFilter
            tags={tagsShown}
            selected={effTags}
            onChange={setTagFilter}
            unavailable={effExcludeTags}
            untagged={
              anyUntagged ? { on: effUntagged, count: untaggedCount, onChange: setUntaggedFilter } : undefined
            }
          />
          <TagFilter
            tags={tagsShown}
            selected={effExcludeTags}
            onChange={setTagExclude}
            unavailable={effTags}
            title="Exclude tags"
            placeholder="Exclude tag…"
            variant="exclude"
          />
          <FilterList
            title="Stacks"
            entries={stackShown}
            selected={effStack}
            onSelect={setStackFilter}
            renderLabel={(k) => {
              const i = k.lastIndexOf("#");
              return (
                <span className="lbl">
                  <RepoName className="ident" name={k.slice(0, i)} /> #{k.slice(i + 1)}
                </span>
              );
            }}
          />
        </FilterRail>

        {viewMode === "list" ? (
          <BoardListView
            cards={listCards}
            loading={boardQuery.isLoading}
            query={listQuery}
            onQueryChange={setListQuery}
            badgeCards={badgeCards}
            tags={tags}
            needsActionCard={needsActionCard}
            cardProps={cardProps}
            onSelectionChange={setListSelectedIds}
          />
        ) : (
        <div className="board-lanes">
          {LANES.map((lane) => {
            const cards = byLane.get(lane.key) ?? [];
            const canAdd = lane.key === "backlog" || lane.key === "reviews";
            const collapsed = collapsedLanes.includes(lane.key);

            if (collapsed) {
              return (
                <button
                  className="board-lane board-lane-collapsed"
                  key={lane.key}
                  onClick={() => toggleLane(lane.key)}
                  title={`Expand ${lane.label}`}
                >
                  <span className="board-lane-collapsed-title">{lane.label}</span>
                  <span className="n">{cards.length}</span>
                </button>
              );
            }

            return (
              <div className="board-lane" key={lane.key}>
                <div className="board-lane-head">
                  <button className="btn-icon" title={`Collapse ${lane.label}`} onClick={() => toggleLane(lane.key)}>
                    <Icon name="chev" size={12} className="board-lane-collapse-chev" />
                  </button>
                  <span className="board-lane-title">{lane.label}</span>
                  <span className="n">{cards.length}</span>
                  <div className="cr-spacer" />
                  {canAdd && (
                    <button className="btn-icon" title="Track an issue/PR by URL" onClick={() => setAddingLane(addingLane === lane.key ? null : lane.key)}>
                      <Icon name="plus" size={12} />
                    </button>
                  )}
                  {lane.key === "done" && cards.length > 0 && (
                    <button className="btn-icon" title={`Archive cards done more than ${archiveAgeLabel} ago`} onClick={confirmArchive}>
                      <Icon name="archive" size={12} />
                    </button>
                  )}
                </div>
                {addingLane === lane.key && (
                  <form className="board-lane-add" onSubmit={submitAdd}>
                    <input
                      className="input"
                      autoFocus
                      placeholder="GitHub URL or owner/repo#n"
                      value={addValue}
                      onChange={(e) => setAddValue(e.target.value)}
                    />
                    <button type="submit" className="btn btn-sm">
                      Track
                    </button>
                  </form>
                )}
                <div className="board-lane-cards">
                  {boardQuery.isLoading && <p className="muted">Loading…</p>}
                  {!boardQuery.isLoading && cards.length === 0 && <p className="muted faint">Empty</p>}
                  {cards.map((card) => (
                    <BoardCard
                      key={card.id}
                      card={card}
                      badgeCounted={badgeCards.has(card.id)}
                      tags={tags}
                      {...cardProps(card)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        )}
      </div>

      {showTrackDialog && <TrackPrDialog onClose={() => setShowTrackDialog(false)} />}
      {batchRoutineCards && <BatchRoutineModal cards={batchRoutineCards} onClose={() => setBatchRoutineCards(null)} />}
    </section>
      <WorkspaceChatDrawer page="board" scope="board" />
    </div>
  );
}
