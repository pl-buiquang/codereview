import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Decoration,
  Diff,
  Hunk,
  expandFromRawCode,
  getCollapsedLinesCountBetween,
  parseDiff,
  type ChangeData,
  type FileData,
  type HunkData,
  type ViewType,
} from "react-diff-view";
import { api, pickSavePath } from "../lib/api";
import { reviewDiffQuery } from "../lib/reviewQueries";
import { useRepoWatch } from "../lib/useRepoWatch";
import { useExternalDbRefresh } from "../lib/useExternalDbRefresh";
import { toast } from "../lib/toast";
import { confirmDialog } from "../lib/confirm";
import {
  anchorByLine,
  changeKeyOf,
  countChanges,
  fileDisplayPath,
  languageForPath,
  hunkContextSnippet,
  indexFile,
  exceedsDiffLimit,
  isLargeDiff,
  leadingExpandRange,
  rightLinesText,
  sourceLineCount,
  suggestionFence,
  tokenizeFile,
  trailingExpandRange,
  trailingGap,
} from "../lib/diff";
import { useSyntaxReady } from "../lib/highlight";
import { useDefinitionLinks, type DefinitionLookup } from "../lib/useDefinitionLinks";
import { recordJump, registerReviewNav, type AltPanePos } from "../lib/navHistory";
import { DefinitionPopover } from "./DefinitionPopover";
import { filterDiffMatches, wrapIndex, type DiffMatch } from "../lib/diffSearch";
import { categorize, compileCategoryRules, type FileCategory } from "../lib/fileCategory";
import { FileJumpList, type CommentJump } from "./FileJumpList";
import { FileJumpPicker, type FileEntry } from "./FileJumpPicker";
import {
  FocusDigest,
  FocusHiddenBar,
  FocusHunkMeta,
  useFocusActions,
  useGenerateFocus,
  type FocusActions,
  type GenerateFocus,
} from "./Focus";
import {
  buildFocusModel,
  originalsIn,
  type Anchor,
  type FileFocus,
  type HunkFocus,
} from "../lib/focus";
import { approveAndAutoMerge } from "../lib/prActions";
import { FileViewPane } from "./FileViewPane";
import { useDiffViewMode, type BlameRepo } from "../lib/blame";
import { ViewOptionsMenu } from "./ViewOptionsMenu";
import { useBlameGutter, type OpenCommitFile } from "./BlameGutter";
import { ViewFileButton } from "./ViewFileButton";
import { FileHistoryList } from "./FileHistoryList";
import { CommitFileView } from "./CommitFileView";
import { GithubThread } from "./GithubThread";
import { ShortcutHelp } from "./ShortcutHelp";
import { Markdown } from "./Markdown";
import { ChatPanel } from "./ChatPanel";
import { PublishButton } from "./PublishButton";
import { FixupReviewActions } from "./FixupReviewActions";
import { CommitPicker } from "./CommitPicker";
import { NewCommitsQuickView } from "./NewCommitsQuickView";
import { UpdateReviewButton } from "./UpdateReviewButton";
import { PrMetaPanel, usePrMeta } from "./PrMetaPanel";
import { ReviewSummaryRow } from "./ReviewSummaryRow";
import { ReviewSwitcher } from "./ReviewSwitcher";
import { StackNav } from "./StackNav";
import { RelatedPrSelect } from "./RelatedPrSelect";
import { actionFor } from "../lib/shortcuts";
import { trackPane, trackShortcut, usePaneActivity } from "../lib/activity";
import { ImportCommentsDialog } from "./ImportCommentsDialog";
import { ArtifactsBadge, AutoMergeBadge, CiBadge, MergeableBadge, ReviewDecisionBadge, PrStatusChip } from "./InboxBadges";
import { ArtifactPane } from "./ArtifactPane";
import { usePrArtifacts } from "../lib/artifacts";
import { Icon } from "./icons";
import { AgentSessionItems, KebabMenu } from "./KebabMenu";
import { githubPrUrl } from "../lib/githubUrl";
import { useDebouncedCallback } from "../lib/useDebouncedCallback";
import { currentShortcutBindings, parseBotLogins, useAiDisabledReason, useSettingsStore } from "../lib/settings";
import { PrConversationRow } from "./PrConversationRow";
import { autoSyncRefetch } from "../lib/sync";
import { useUIStore } from "../store";
import {
  isEditableTarget,
  moveCursorKey,
  pickThread,
  type FileKbHandle,
  type JumpListHandle,
} from "../lib/keyboard";
import {
  formatCommentThreadForChat,
  groupThreads,
  isDraftReply,
  type CommentThread,
} from "../lib/threads";
import {
  DEFAULT_COMMENT_FILTER,
  githubThreadItem,
  isToPublish,
  localCommentItem,
  matchesCommentFilter,
  type CommentFilter,
} from "../lib/commentFilter";
import { anchorPin, isCommentOutdated } from "../lib/staleness";
import { scrollIntoViewSettled } from "../lib/scroll";
import { summaryLine } from "../lib/text";
import { prContextKey, useActiveRoutineRuns } from "../lib/routines";
import { RoutineLaunchModal } from "./routines/RoutineLaunchModal";
import { ImageDiffLink } from "./ImageDiffLink";
import { ImageDiffPane } from "./ImageDiffPane";
import { ExplainerPane } from "./ExplainerPane";
import { explainerAction, runExplainer, useExplainerStatus, useExplainerUi } from "../lib/explainer";
import { imageDiffAction, isImagePath, isRasterImagePath, openImageDiffs, useImageDiffStatus, useImageDiffUi } from "../lib/imageDiff";
import {
  AI_SUBTAGS,
  isAiTag,
  tagLabel,
  tagTitle,
  willPublish,
  type CommentTag,
} from "../lib/commentTag";
import type {
  AiReviewLayer,
  Comment,
  FocusView,
  FreshnessResult,
  PrMeta,
  PrThread,
  PrThreadCtx,
  ReviewDetail,
  ReviewEvent,
  Side,
} from "../lib/types";

const noop = () => {};

type AltPane = AltPanePos;

const NO_CLONE = "Blame and history need a local clone of this repository";
const NO_BLAME_REPO: BlameRepo = { repoId: -1, owner: null, name: null };

const EXPAND_CHUNK = 20;

/** Scroll an element to the middle of its scroller and flash it briefly. */
function scrollToAndFlash(el: HTMLElement) {
  scrollIntoViewSettled(el);
  el.classList.add("kb-flash");
  setTimeout(() => el.classList.remove("kb-flash"), 900);
}

/** Scroll a diff row to the middle of its scroller and flash its cells (go-to-definition). */
export function flashRow(row: HTMLElement) {
  scrollIntoViewSettled(row);
  row.classList.add("def-flash");
  setTimeout(() => row.classList.remove("def-flash"), 1500);
}

const panelMaxWidth = () => Math.round(window.innerWidth * 0.6);

export function ReviewView({ reviewId }: { reviewId: number }) {
  const queryClient = useQueryClient();
  const defaultViewType = useSettingsStore((s) => s.defaultViewType);
  const { viewType, setViewType, blame, toggleBlame, enableBlame } = useDiffViewMode(defaultViewType);
  const [filePanePath, setFilePanePath] = useState<string | null>(null);
  const [filePaneFocus, setFilePaneFocus] = useState<{ line: number } | null>(null);
  const [altPane, setAltPane] = useState<AltPane | null>(null);
  const openFilePane = useCallback((path: string | null, line?: number) => {
    setAltPane(null);
    setFilePanePath(path);
    setFilePaneFocus(path != null && line != null ? { line } : null);
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [chatCollapsed, setChatCollapsed] = useState(true);
  const [prDetailsCollapsed, setPrDetailsCollapsed] = useState(true);
  const paneState = useRef({ sidebarCollapsed, chatCollapsed, prDetailsCollapsed });
  paneState.current = { sidebarCollapsed, chatCollapsed, prDetailsCollapsed };
  const [leftWidth, setLeftWidth] = useState(248);
  const [rightWidth, setRightWidth] = useState(360);
  const [maximized, setMaximized] = useState<"left" | "right" | null>(null);
  const [pendingChatMessage, setPendingChatMessage] = useState<string | null>(null);
  const [pendingChatDraft, setPendingChatDraft] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<"all" | FileCategory>("all");
  const [commentFilter, setCommentFilter] = useState<CommentFilter>(DEFAULT_COMMENT_FILTER);
  const diffAreaRef = useRef<HTMLDivElement>(null);
  const filePaneBodyRef = useRef<HTMLDivElement>(null);
  const summaryBodyRef = useRef<string | null>(null);

  // Keyboard navigation. The single window listener lives here (see the effect
  // below); FileJumpList and each FileReview publish imperative handles into
  // these refs so the dispatcher can drive them without re-rendering this heavy
  // diff subtree on every scrollspy tick.
  const isActiveTab = useUIStore(
    (s) => s.activeTabId === `review-${reviewId}`,
  );
  useExternalDbRefresh(reviewId, isActiveTab);
  const [showHelp, setShowHelp] = useState(false);
  const jumpListRef = useRef<JumpListHandle | null>(null);
  const fileKbRef = useRef(new Map<number, FileKbHandle>());
  const cursorFileRef = useRef<number | null>(null);

  // Find-in-diff (Cmd/Ctrl+F): scans every file's diff lines, highlights matches,
  // and jumps between them (Enter / Shift+Enter), expanding a collapsed ("viewed")
  // file when a match lands inside it.
  const [searchOpen, setSearchOpen] = useState(false);
  const [fileJumpOpen, setFileJumpOpen] = useState(false);
  usePaneActivity("filePane", filePanePath != null);
  usePaneActivity("altPane", altPane != null, { kind: altPane?.kind });
  usePaneActivity("find", searchOpen);
  usePaneActivity("fileJump", fileJumpOpen);
  usePaneActivity("shortcutHelp", showHelp);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIdx, setSearchIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Hunk ids shown temporarily by "show" / search; never persisted.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const reveal = useCallback(
    (ids: string[]) => setRevealed((prev) => new Set([...prev, ...ids])),
    [],
  );
  const unreveal = useCallback(
    (ids: string[]) =>
      setRevealed((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      }),
    [],
  );
  const [summaryAppend, setSummaryAppend] = useState<{ text: string; nonce: number } | null>(
    null,
  );
  const focusActions = useFocusActions(reviewId);
  // Stable handlers: ReviewDiff/FileReview are memoized so a tab switch (which
  // re-renders this view via isActiveTab) leaves the heavy diff subtree alone.
  const onDiffSaved = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["review", reviewId] });
  }, [queryClient, reviewId]);
  const onDiffCommentsChanged = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["review", reviewId] }),
    [queryClient, reviewId],
  );
  const generateFocus = useGenerateFocus(reviewId);

  const detailQuery = useQuery({
    queryKey: ["review", reviewId],
    queryFn: () => api.getReview(reviewId),
  });
  const detailData = detailQuery.data;
  const hasClone = detailData?.local_path != null && detailData.review.head_sha != null;
  const blameRepoId = detailData?.target.repo_id;
  const blameOwner = detailData?.remote_owner ?? null;
  const blameName = detailData?.remote_name ?? null;
  const blameRepo = useMemo<BlameRepo | null>(
    () => (blameRepoId != null ? { repoId: blameRepoId, owner: blameOwner, name: blameName } : null),
    [blameRepoId, blameOwner, blameName],
  );
  const openCommitFile = useCallback<OpenCommitFile>(
    ({ sha, path, summary }) => {
      recordJump();
      setFilePanePath(null);
      setAltPane({ kind: "commit", sha, path, summary });
      enableBlame();
    },
    [enableBlame],
  );
  const openHistory = useCallback((path: string, sha?: string) => {
    recordJump();
    setFilePanePath(null);
    setAltPane({ kind: "history", path, sha });
  }, []);
  const closeAltPane = useCallback(() => {
    recordJump();
    setAltPane(null);
  }, []);
  // Local targets (and PRs with a clone) follow the branch via the repo watcher.
  useRepoWatch(detailQuery.data?.local_path != null ? detailQuery.data.target.repo_id : null);

  const diffQuery = useQuery(reviewDiffQuery(reviewId, detailQuery.data));

  useEffect(() => {
    if (detailQuery.data) {
      setSidebarCollapsed(detailQuery.data.review.sidebar_collapsed);
      setChatCollapsed(detailQuery.data.review.chat_collapsed);
      setPrDetailsCollapsed(detailQuery.data.review.pr_details_collapsed);
      setLeftWidth(detailQuery.data.review.left_panel_width);
      setRightWidth(detailQuery.data.review.right_panel_width);
    }
  }, [
    detailQuery.data?.review.sidebar_collapsed,
    detailQuery.data?.review.chat_collapsed,
    detailQuery.data?.review.pr_details_collapsed,
    detailQuery.data?.review.left_panel_width,
    detailQuery.data?.review.right_panel_width,
  ]);

  const toggleMaximize = useCallback((side: "left" | "right") => {
    setMaximized((prev) => (prev === side ? null : side));
  }, []);
  const toggleLeftMaximize = useCallback(() => toggleMaximize("left"), [toggleMaximize]);
  const toggleRightMaximize = useCallback(() => toggleMaximize("right"), [toggleMaximize]);

  const toggleSidebar = useCallback(() => {
    trackPane("sidebar", paneState.current.sidebarCollapsed);
    setMaximized((m) => (m === "left" ? null : m));
    setSidebarCollapsed((prev) => {
      const next = !prev;
      api.setSidebarCollapsed(reviewId, next);
      return next;
    });
  }, [reviewId]);

  const hasPrMeta =
    detailQuery.data?.target.kind === "github_pr" &&
    !!detailQuery.data.remote_owner &&
    !!detailQuery.data.remote_name &&
    detailQuery.data.target.github_pr_number != null;

  const togglePrDetails = useCallback(() => {
    trackPane("prDetails", paneState.current.prDetailsCollapsed);
    setPrDetailsCollapsed((prev) => {
      const next = !prev;
      api
        .setPrDetailsCollapsed(reviewId, next)
        .catch((e) => toast.error(`Could not save PR details state: ${String(e)}`));
      return next;
    });
  }, [reviewId]);

  const toggleChat = useCallback(() => {
    trackPane("chat", paneState.current.chatCollapsed);
    setMaximized((m) => (m === "right" ? null : m));
    setChatCollapsed((prev) => {
      const next = !prev;
      api.setChatCollapsed(reviewId, next);
      return next;
    });
  }, [reviewId]);

  const startResize = useCallback(
    (side: "left" | "right") => (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const panelMax = panelMaxWidth();
      const startLeft = maximized === "left" ? panelMax : leftWidth;
      const startRight = maximized === "right" ? panelMax : rightWidth;
      if (maximized === side) setMaximized(null);
      let finalLeft = startLeft;
      let finalRight = startRight;

      const onMove = (ev: MouseEvent) => {
        const delta = ev.clientX - startX;
        if (side === "left") {
          finalLeft = Math.max(160, Math.min(panelMaxWidth(), startLeft + delta));
          setLeftWidth(finalLeft);
        } else {
          finalRight = Math.max(200, Math.min(panelMaxWidth(), startRight - delta));
          setRightWidth(finalRight);
        }
      };

      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        api.setPanelWidths(reviewId, finalLeft, finalRight);
      };

      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    },
    [reviewId, leftWidth, rightWidth, maximized],
  );

  const openChat = useCallback(() => {
    if (paneState.current.chatCollapsed) trackPane("chat", true);
    setChatCollapsed((prev) => {
      if (prev) {
        api.setChatCollapsed(reviewId, false);
        return false;
      }
      return prev;
    });
  }, [reviewId]);

  const sendToChat = useCallback((formattedMsg: string) => {
    setPendingChatMessage(formattedMsg);
    openChat();
  }, [openChat]);

  /** Prefill the chat input without sending (GitHub thread "Send to chat"). */
  const draftToChat = useCallback((text: string) => {
    setPendingChatDraft(text);
    openChat();
  }, [openChat]);

  const target = detailQuery.data?.target;
  const owner = detailQuery.data?.remote_owner ?? null;
  const name = detailQuery.data?.remote_name ?? null;
  const prNumber = target?.github_pr_number ?? null;
  // Kept separate from ["review", id] so comment-autosave invalidations don't
  // refetch GitHub threads (and vice-versa). The mirrored copy shows until the
  // live fetch lands.
  const threadsEnabled = target?.kind === "github_pr" && !!owner && !!name && prNumber != null;
  const mirroredThreads = useQuery({
    queryKey: ["pr-threads-mirror", owner, name, prNumber],
    enabled: threadsEnabled,
    queryFn: () => api.mirrorPrThreads(owner!, name!, prNumber!),
    staleTime: Infinity,
  });
  // The threads facet: always fetched while this Review tab is active.
  const autoSync = useSettingsStore((s) => s.autoSync);
  const threadsQuery = useQuery({
    queryKey: ["pr-threads", owner, name, prNumber],
    enabled: threadsEnabled && isActiveTab,
    queryFn: () => api.prReviewThreads(owner!, name!, prNumber!),
    placeholderData: mirroredThreads.data ?? undefined,
    staleTime: 30_000,
    ...autoSyncRefetch(autoSync, 3 * 60_000),
  });
  const discussionSubjectId = target?.kind === "github_pr" ? (target.gh_pr_id ?? null) : null;
  const botLoginsSetting = useSettingsStore((s) => s.botLogins);
  const discussionBots = useMemo(() => [...parseBotLogins(botLoginsSetting)], [botLoginsSetting]);
  const discussionRules = useSettingsStore((s) => s.conversationIgnoreRules);
  const mirroredDiscussion = useQuery({
    queryKey: ["pr-discussion-mirror", discussionSubjectId, discussionBots, discussionRules],
    enabled: discussionSubjectId != null,
    queryFn: () => api.mirrorPrDiscussion(discussionSubjectId!, discussionBots, discussionRules),
    staleTime: Infinity,
  });
  const discussionQuery = useQuery({
    queryKey: ["pr-discussion", discussionSubjectId, discussionBots, discussionRules],
    enabled: discussionSubjectId != null && isActiveTab,
    queryFn: () => api.prDiscussion(discussionSubjectId!, discussionBots, discussionRules),
    placeholderData: mirroredDiscussion.data ?? undefined,
    staleTime: 30_000,
    ...autoSyncRefetch(autoSync, 3 * 60_000),
  });
  const diffThreads = useMemo(
    () => (threadsQuery.data ?? []).filter((t) => matchesCommentFilter(githubThreadItem(t), commentFilter)),
    [threadsQuery.data, commentFilter],
  );

  // n/p: stateless, DOM-query based. Collect rendered thread blocks inside the
  // scroll container (skipping a .line-widget that holds only an open composer),
  // then scroll to the first below / last above the current offset.
  const npThreadNav = useCallback((dir: 1 | -1) => {
    const root = diffAreaRef.current;
    if (!root) return;
    const els = [
      ...root.querySelectorAll<HTMLElement>(
        ".line-widget, .github-thread, .file-comments, .orphan-comments, .removed-file-group",
      ),
    ].filter(
      (el) =>
        el.classList.contains("github-thread") ||
        el.querySelector(".comment-item") != null,
    );
    if (els.length === 0) return;
    const rootTop = root.getBoundingClientRect().top;
    const tops = els.map(
      (el) => el.getBoundingClientRect().top - rootTop + root.scrollTop,
    );
    const idx = pickThread(tops, root.scrollTop, dir);
    if (idx == null) return;
    scrollToAndFlash(els[idx]);
  }, []);

  // Parsed diff lifted here so search can scan every file (ReviewDiff renders it).
  const files = useMemo(
    () => (diffQuery.data != null ? parseDiff(diffQuery.data) : []),
    [diffQuery.data],
  );

  const imageFileCount = useMemo(() => files.filter((f) => isImagePath(fileDisplayPath(f))).length, [files]);

  const fileTestPatterns = useSettingsStore((s) => s.fileTestPatterns);
  const fileConfigPatterns = useSettingsStore((s) => s.fileConfigPatterns);
  const categoryRules = useMemo(
    () => compileCategoryRules(fileTestPatterns, fileConfigPatterns),
    [fileTestPatterns, fileConfigPatterns],
  );

  const focusQuery = useQuery({
    queryKey: ["focus", reviewId, detailQuery.data?.review.head_sha],
    enabled: detailQuery.data != null,
    queryFn: () => api.getFocus(reviewId),
  });
  const focusView = focusQuery.data ?? null;

  const focusAnchors = useMemo<Anchor[]>(() => {
    const out: Anchor[] = [];
    for (const c of detailQuery.data?.comments ?? []) {
      if (c.origin === "file_view" || isDraftReply(c) || c.parent_id != null || isAiTag(c.tag))
        continue;
      if (c.subject_type === "file") {
        out.push({ path: c.file_path, side: "FILE", line: -1 });
        continue;
      }
      out.push({ path: c.file_path, side: c.side, line: c.line });
      if (c.start_line != null) out.push({ path: c.file_path, side: c.side, line: c.start_line });
    }
    for (const t of threadsQuery.data ?? []) {
      if (!t.path) continue;
      out.push({ path: t.path, side: t.line == null ? "FILE" : (t.diffSide ?? "RIGHT"), line: t.line ?? -1 });
    }
    return out;
  }, [detailQuery.data?.comments, threadsQuery.data]);

  const focusModel = useMemo(
    () =>
      buildFocusModel(
        files.map((f) => ({ path: fileDisplayPath(f), hunks: f.hunks })),
        focusView,
        focusAnchors,
        revealed,
      ),
    [files, focusView, focusAnchors, revealed],
  );

  // Files focus hides entirely are removed from both panes, same as the type
  // filter — not just greyed out.
  const focusHiddenPaths = useMemo(() => {
    const set = new Set<string>();
    for (const f of focusModel ?? []) if (f.fullyHidden) set.add(f.path);
    return set;
  }, [focusModel]);

  const visibleFileIdx = useMemo(() => {
    if (typeFilter === "all" && focusHiddenPaths.size === 0) return null;
    const set = new Set<number>();
    files.forEach((f, i) => {
      const path = fileDisplayPath(f);
      if (focusHiddenPaths.has(path)) return;
      if (typeFilter !== "all" && categorize(path, categoryRules) !== typeFilter) return;
      set.add(i);
    });
    return set;
  }, [files, categoryRules, typeFilter, focusHiddenPaths]);

  // Files the `t` jump picker offers: the same set the sidebar list shows.
  const jumpPickerFiles = useMemo(
    (): FileEntry[] =>
      files.flatMap((f, i) =>
        visibleFileIdx == null || visibleFileIdx.has(i)
          ? [{ path: fileDisplayPath(f), ...countChanges(f) }]
          : [],
      ),
    [files, visibleFileIdx],
  );

  const jumpToFile = useCallback((fileIndex: number) => {
    // Deferred a frame: revealing a focus-hidden file re-renders it into the
    // DOM, which hasn't happened yet when onReveal/onJump fire together.
    requestAnimationFrame(() => {
      const el = diffAreaRef.current?.querySelector<HTMLElement>(`#file-${fileIndex}`);
      if (el) scrollIntoViewSettled(el, "start");
    });
  }, []);

  // Per-file change index, built once the find bar opens (covers every file,
  // including collapsed ones); search then re-filters it per keystroke.
  const perFileMeta = useMemo(
    () => (searchOpen ? files.map((f) => indexFile(f).metaByKey) : []),
    [searchOpen, files],
  );
  const largeDiffMaxLines = useSettingsStore((s) => s.largeDiffMaxLines);
  const largeFileIdx = useMemo(
    () => new Set(files.flatMap((f, i) => (isLargeDiff(f, largeDiffMaxLines) ? [i] : []))),
    [files, largeDiffMaxLines],
  );
  const matches = useMemo<DiffMatch[]>(() => {
    if (!searchOpen) return [];
    return filterDiffMatches(perFileMeta, searchQuery).filter(
      (m) =>
        (visibleFileIdx == null || visibleFileIdx.has(m.fileIndex)) && !largeFileIdx.has(m.fileIndex),
    );
  }, [searchOpen, perFileMeta, searchQuery, visibleFileIdx, largeFileIdx]);
  const curMatch = matches.length ? matches[wrapIndex(searchIdx, matches.length)] : null;
  const matchKeysByFile = useMemo(() => {
    const m = new Map<number, Set<string>>();
    for (const mt of matches) {
      let set = m.get(mt.fileIndex);
      if (!set) {
        set = new Set();
        m.set(mt.fileIndex, set);
      }
      set.add(mt.changeKey);
    }
    return m;
  }, [matches]);

  // Reveal a collapsed file when search navigates into it (optimistic un-view).
  const expandForSearch = useMutation({
    mutationFn: (path: string) => api.setFileViewed(reviewId, path, false),
    onMutate: async (path: string) => {
      const key = ["review", reviewId];
      await queryClient.cancelQueries({ queryKey: key });
      const prev = queryClient.getQueryData<ReviewDetail>(key);
      queryClient.setQueryData<ReviewDetail>(key, (old) =>
        old ? { ...old, viewed_files: old.viewed_files.filter((p) => p !== path) } : old,
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["review", reviewId], ctx.prev);
    },
  });

  // Scroll the current match into view; if its file is collapsed, expand it first
  // (the un-view changes viewedSig, re-running this effect to do the scroll).
  const viewedSig = (detailQuery.data?.viewed_files ?? []).join("\n");

  // Inbox "Open in review": scroll to a GitHub thread once it can render. Each
  // step that hides the thread (comment filter, type filter, a viewed file)
  // is undone first, which re-runs this effect.
  const threadJump = useUIStore((s) => s.threadJump);
  const clearThreadJump = useUIStore((s) => s.clearThreadJump);
  useEffect(() => {
    if (!threadJump || !isActiveTab || !owner || !name || prNumber == null) return;
    if (
      owner.toLowerCase() !== threadJump.owner.toLowerCase() ||
      name.toLowerCase() !== threadJump.name.toLowerCase() ||
      prNumber !== threadJump.number
    ) {
      return;
    }
    if (!threadsQuery.data || diffQuery.isLoading) return;
    const thread = threadsQuery.data.find((t) => t.id === threadJump.threadId);
    if (!thread) {
      if (threadsQuery.isFetching) return;
      toast.error("That thread is no longer on this PR");
      clearThreadJump();
      return;
    }
    const path = thread.path;
    if (!matchesCommentFilter(githubThreadItem(thread), commentFilter)) {
      setCommentFilter(DEFAULT_COMMENT_FILTER);
      return;
    }
    if (path && typeFilter !== "all" && categorize(path, categoryRules) !== typeFilter) {
      setTypeFilter("all");
      return;
    }
    if (path && (detailQuery.data?.viewed_files ?? []).includes(path)) {
      expandForSearch.mutate(path);
      return;
    }
    let frames = 0;
    let raf = 0;
    const find = () => {
      const el = diffAreaRef.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(thread.id)}"]`);
      if (el) {
        scrollToAndFlash(el);
        clearThreadJump();
        return;
      }
      if (++frames > 60) {
        const fi = files.findIndex((f) => fileDisplayPath(f) === path);
        if (fi >= 0) jumpToFile(fi);
        toast.error("That thread isn't shown in the diff");
        clearThreadJump();
        return;
      }
      raf = requestAnimationFrame(find);
    };
    raf = requestAnimationFrame(find);
    return () => cancelAnimationFrame(raf);
  }, [
    threadJump,
    isActiveTab,
    owner,
    name,
    prNumber,
    threadsQuery.data,
    threadsQuery.isFetching,
    diffQuery.isLoading,
    commentFilter,
    typeFilter,
    viewedSig,
    files,
  ]);
  useEffect(() => {
    if (!searchOpen || !curMatch) return;
    const file = files[curMatch.fileIndex];
    if (!file) return;
    const path = fileDisplayPath(file);
    if ((detailQuery.data?.viewed_files ?? []).includes(path)) {
      expandForSearch.mutate(path);
      return;
    }
    const raf = requestAnimationFrame(() => {
      diffAreaRef.current
        ?.querySelector(".search-current")
        ?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(raf);
  }, [searchOpen, searchIdx, matches, viewedSig, files, revealed]);

  // A match inside a focus-hidden hunk reveals it, like un-viewing a file.
  useEffect(() => {
    if (!searchOpen || !curMatch || !focusModel) return;
    const meta = perFileMeta[curMatch.fileIndex]?.get(curMatch.changeKey);
    const file = files[curMatch.fileIndex];
    if (!meta || !file) return;
    const i = file.hunks.findIndex((h) => h.content === meta.hunk);
    const hf = focusModel[curMatch.fileIndex]?.hunks[i];
    if (hf?.hidden && hf.entry) reveal([hf.entry.hunk_id]);
  }, [searchOpen, curMatch, focusModel, perFileMeta, files, reveal]);

  // Go to definition: Cmd/Ctrl-hover underlines identifiers that have a declaration, Cmd/Ctrl-click
  // opens the popover (see useDefinitionLinks / DefinitionPopover).
  const [definition, setDefinition] = useState<DefinitionLookup | null>(null);
  const closeDefinition = useCallback(() => setDefinition(null), []);
  const pin = `${detailQuery.data?.review.base_sha ?? ""}:${detailQuery.data?.review.head_sha ?? ""}`;
  const diffPaths = useMemo(() => files.map(fileDisplayPath), [files]);
  useDefinitionLinks({
    rootRef: diffAreaRef,
    from: "diff",
    enabled: isActiveTab && detailQuery.data != null,
    reviewId,
    pin,
    diffPaths,
    onLookup: setDefinition,
  });

  // "SIDE:line" -> change key per file, built on first use.
  const anchorsRef = useRef(new WeakMap<FileData, Map<string, string>>());
  const anchorsOf = useCallback((file: FileData) => {
    let anchors = anchorsRef.current.get(file);
    if (!anchors) {
      anchors = indexFile(file).keyByAnchor;
      anchorsRef.current.set(file, anchors);
    }
    return anchors;
  }, []);
  const lineInDiff = useCallback(
    (path: string, side: Side, line: number) => {
      const file = files.find((f) => fileDisplayPath(f) === path);
      return !!file && anchorsOf(file).has(`${side}:${line}`);
    },
    [files, anchorsOf],
  );

  // Scroll to a diff line and flash it. Each thing that hides the row (a viewed file, the type
  // filter, a focus-hidden hunk) is undone first, which re-runs this effect.
  const [lineJump, setLineJump] = useState<{ path: string; side: Side; line: number } | null>(null);
  const jumpToLine = useCallback(
    (path: string, side: Side, line: number) => setLineJump({ path, side, line }),
    [],
  );
  useEffect(() => {
    if (!lineJump || !isActiveTab) return;
    const { path, side, line } = lineJump;
    const fi = files.findIndex((f) => fileDisplayPath(f) === path);
    const key = fi >= 0 ? anchorsOf(files[fi]).get(`${side}:${line}`) : undefined;
    if (fi < 0 || !key) {
      setLineJump(null);
      return;
    }
    if ((detailQuery.data?.viewed_files ?? []).includes(path)) {
      expandForSearch.mutate(path);
      return;
    }
    if (typeFilter !== "all" && categorize(path, categoryRules) !== typeFilter) {
      setTypeFilter("all");
      return;
    }
    const hunkIdx = files[fi].hunks.findIndex((h) => h.changes.some((c) => changeKeyOf(c) === key));
    const hf = focusModel?.[fi]?.hunks[hunkIdx];
    if (hf?.hidden && hf.entry) {
      reveal([hf.entry.hunk_id]);
      return;
    }
    let frames = 0;
    let raf = 0;
    const find = () => {
      const cell = diffAreaRef.current?.querySelector<HTMLElement>(
        `#file-${fi} [data-change-key="${CSS.escape(key)}"]`,
      );
      const row = cell?.closest<HTMLElement>("tr") ?? cell;
      if (row) {
        flashRow(row);
        setLineJump(null);
        return;
      }
      if (++frames > 60) {
        jumpToFile(fi);
        toast.error("That line isn't shown in the diff");
        setLineJump(null);
        return;
      }
      raf = requestAnimationFrame(find);
    };
    raf = requestAnimationFrame(find);
    return () => cancelAnimationFrame(raf);
  }, [lineJump, isActiveTab, files, anchorsOf, viewedSig, typeFilter, categoryRules, focusModel, reveal, jumpToFile]);

  const [commentJump, setCommentJump] = useState<CommentJump | null>(null);
  useEffect(() => {
    if (!commentJump || !isActiveTab) return;
    const { path, attr, id } = commentJump;
    const fi = files.findIndex((f) => fileDisplayPath(f) === path);
    if (fi >= 0) {
      if ((detailQuery.data?.viewed_files ?? []).includes(path)) {
        expandForSearch.mutate(path);
        return;
      }
      if (typeFilter !== "all" && categorize(path, categoryRules) !== typeFilter) {
        setTypeFilter("all");
        return;
      }
      const ff = focusModel?.[fi];
      if (ff?.fullyHidden) {
        const ids = [...ff.hunks, ...(ff.whole ? [ff.whole] : [])].flatMap((h) =>
          h.hidden && h.entry ? [h.entry.hunk_id] : [],
        );
        if (ids.length > 0) {
          reveal(ids);
          return;
        }
      }
    }
    let frames = 0;
    let raf = 0;
    const find = () => {
      const el = diffAreaRef.current?.querySelector<HTMLElement>(`[${attr}="${CSS.escape(id)}"]`);
      if (el) {
        scrollToAndFlash(el);
        setCommentJump(null);
        return;
      }
      if (++frames > 60) {
        if (fi >= 0) jumpToFile(fi);
        toast.error("That comment isn't shown in the diff");
        setCommentJump(null);
        return;
      }
      raf = requestAnimationFrame(find);
    };
    raf = requestAnimationFrame(find);
    return () => cancelAnimationFrame(raf);
  }, [commentJump, isActiveTab, files, viewedSig, typeFilter, categoryRules, focusModel, reveal, jumpToFile]);

  // Back/Forward (Cmd+←/→) also undo/redo definition jumps: lend the history this view's
  // scroll position and file pane, and record the origin right before each jump.
  const navState = useRef({ filePanePath, filePaneFocus, altPane });
  navState.current = { filePanePath, filePaneFocus, altPane };
  useEffect(
    () =>
      registerReviewNav(reviewId, {
        capture: () => {
          const { filePanePath: path, filePaneFocus: focus, altPane: alt } = navState.current;
          return {
            scrollTop: diffAreaRef.current?.scrollTop ?? 0,
            filePane: path
              ? { path, line: focus?.line, scrollTop: filePaneBodyRef.current?.scrollTop }
              : null,
            altPane: alt,
          };
        },
        restore: (pos) => {
          openFilePane(pos.filePane?.path ?? null, pos.filePane?.line);
          if (pos.altPane) setAltPane(pos.altPane);
          const paneTop = pos.filePane?.scrollTop;
          if (paneTop != null) {
            // the pane loads its file asynchronously: wait until it is tall enough
            let paneFrames = 0;
            const applyPane = () => {
              const body = filePaneBodyRef.current;
              if (body && body.scrollHeight - body.clientHeight >= paneTop - 1) {
                body.scrollTop = paneTop;
              } else if (++paneFrames <= 60) {
                requestAnimationFrame(applyPane);
              }
            };
            requestAnimationFrame(applyPane);
          }
          // the diff may still be laying out (reopened tab): wait until it is tall enough
          let frames = 0;
          const apply = () => {
            const area = diffAreaRef.current;
            if (!area) return;
            if (area.scrollHeight - area.clientHeight >= pos.scrollTop - 1 || ++frames > 60) {
              area.scrollTop = pos.scrollTop;
            } else {
              requestAnimationFrame(apply);
            }
          };
          requestAnimationFrame(apply);
        },
      }),
    [reviewId, openFilePane],
  );
  const jumpFromDefinition = useCallback(
    (path: string, side: Side, line: number) => {
      recordJump();
      jumpToLine(path, side, line);
    },
    [jumpToLine],
  );
  const openFileFromDefinition = useCallback(
    (path: string, line: number) => {
      recordJump();
      openFilePane(path, line);
    },
    [openFilePane],
  );

  useEffect(() => {
    if (!isActiveTab) return;
    const onKey = (e: KeyboardEvent) => {
      const action = actionFor(e, "review", currentShortcutBindings());
      if (action === "find") {
        if (filePanePath || altPane) return; // the file pane searches its own file
        e.preventDefault();
        trackShortcut(action);
        setSearchOpen(true);
        searchInputRef.current?.select();
        return;
      }
      if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (showHelp) {
          setShowHelp(false);
          return;
        }
        if (filePanePath || altPane) return; // FileViewPane owns its own Escape
        const i = cursorFileRef.current;
        if (i != null) fileKbRef.current.get(i)?.clearCursor();
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (filePanePath || altPane || showHelp) {
        // While help is open, only ? toggles it back off.
        if (action === "toggleHelp" && !filePanePath) setShowHelp(false);
        return;
      }
      const jl = jumpListRef.current;
      if (action != null) trackShortcut(action);
      switch (action) {
        case "nextFile":
        case "prevFile": {
          if (!jl || jl.fileCount === 0) return;
          const delta = action === "nextFile" ? 1 : -1;
          const visible =
            visibleFileIdx == null
              ? Array.from({ length: jl.fileCount }, (_, i) => i)
              : [...visibleFileIdx].sort((a, b) => a - b);
          if (visible.length === 0) return;
          const pos = visible.indexOf(jl.activeIndex);
          const nextPos = Math.min(
            visible.length - 1,
            Math.max(0, (pos === -1 ? 0 : pos) + delta),
          );
          const next = visible[nextPos];
          if (next !== jl.activeIndex) jl.jumpTo(next);
          break;
        }
        case "nextThread":
          npThreadNav(1);
          break;
        case "prevThread":
          npThreadNav(-1);
          break;
        case "cursorDown":
        case "cursorUp": {
          const i = jumpListRef.current?.activeIndex ?? 0;
          const prev = cursorFileRef.current;
          if (prev != null && prev !== i) {
            fileKbRef.current.get(prev)?.clearCursor();
          }
          fileKbRef.current.get(i)?.moveCursor(action === "cursorDown" ? 1 : -1);
          cursorFileRef.current = i;
          break;
        }
        case "comment": {
          const i = cursorFileRef.current;
          if (i != null) fileKbRef.current.get(i)?.openComposer();
          break;
        }
        case "toggleSidebar":
          toggleSidebar();
          break;
        case "jumpToFile":
          if (!jl || jl.fileCount === 0) return;
          setFileJumpOpen(true);
          break;
        case "togglePrDetails": {
          // Keep native Space activation on focused controls.
          if (!hasPrMeta) return;
          if (
            e.target instanceof Element &&
            e.target.closest("button, a, summary, [role=button], [role=checkbox], [role=tab]")
          )
            return;
          togglePrDetails();
          break;
        }
        case "toggleChat":
          toggleChat();
          break;
        case "toggleHelp":
          setShowHelp(true);
          break;
        case "toggleBlame":
          if (!hasClone) return;
          toggleBlame();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    isActiveTab,
    showHelp,
    filePanePath,
    altPane,
    hasClone,
    toggleBlame,
    npThreadNav,
    searchOpen,
    toggleSidebar,
    toggleChat,
    togglePrDetails,
    hasPrMeta,
    visibleFileIdx,
  ]);

  if (detailQuery.isLoading) return <section className="main-panel">Loading review…</section>;
  if (detailQuery.isError || !detailQuery.data)
    return (
      <section className="main-panel">
        <p className="error">Could not load review: {String(detailQuery.error)}</p>
      </section>
    );

  const detail = detailQuery.data;
  const readOnly = detail.review.status !== "draft";

  return (
    <section className="main-panel review-panel">
      <ReviewHeader
        detail={detail}
        readOnly={readOnly}
        viewType={viewType}
        setViewType={setViewType}
        blame={blame}
        onToggleBlame={toggleBlame}
        hasClone={hasClone}
        focusView={focusView}
        focusActions={focusActions}
        generateFocus={generateFocus}
        bodyRef={summaryBodyRef}
        collapsed={prDetailsCollapsed}
        togglePrDetails={togglePrDetails}
        imageFileCount={imageFileCount}
        diffEmpty={diffQuery.data != null && diffQuery.data.trim() === ""}
      />

      <div
        className="review-body"
        style={{
          "--left-panel-width": maximized === "left" ? "60vw" : `${leftWidth}px`,
          "--right-panel-width": maximized === "right" ? "60vw" : `${rightWidth}px`,
        } as CSSProperties}
      >
        <FileJumpList
          reviewId={reviewId}
          scrollRootRef={diffAreaRef}
          controlRef={jumpListRef}
          paneCollapsed={sidebarCollapsed}
          onToggle={toggleSidebar}
          maximized={maximized === "left"}
          onToggleMaximize={toggleLeftMaximize}
          threads={threadsQuery.data ?? []}
          hiddenPaths={focusHiddenPaths}
          typeFilter={typeFilter}
          onTypeFilterChange={setTypeFilter}
          commentFilter={commentFilter}
          onCommentFilterChange={setCommentFilter}
          prContext={target?.kind === "github_pr" && owner && name && prNumber != null ? { owner, name, number: prNumber } : null}
          onJumpToComment={setCommentJump}
        />
        {!sidebarCollapsed && <div className="resize-handle" onMouseDown={startResize("left")} />}
        <div className="diff-area" ref={diffAreaRef}>
          {fileJumpOpen && (
            <>
              <div className="file-jump-backdrop" onClick={() => setFileJumpOpen(false)} />
              <div className="file-jump-popup" role="dialog" aria-label="Jump to file">
                <FileJumpPicker
                  autoFocus
                  files={jumpPickerFiles}
                  onDismiss={() => setFileJumpOpen(false)}
                  onPick={(path) => {
                    const idx = files.findIndex((f) => fileDisplayPath(f) === path);
                    if (idx >= 0) jumpListRef.current?.jumpTo(idx);
                  }}
                />
              </div>
            </>
          )}
          {searchOpen && (
            <DiffSearchBar
              inputRef={searchInputRef}
              query={searchQuery}
              count={matches.length}
              index={matches.length ? wrapIndex(searchIdx, matches.length) : 0}
              onChange={(v) => {
                setSearchQuery(v);
                setSearchIdx(0);
              }}
              onNext={() => setSearchIdx((i) => i + 1)}
              onPrev={() => setSearchIdx((i) => i - 1)}
              onClose={() => setSearchOpen(false)}
            />
          )}
          <ReviewSummaryRow
              key={`${detail.review.id}:${detail.review.published_at ?? ""}`}
              reviewId={detail.review.id}
              initialBody={detail.review.body}
              readOnly={readOnly}
              bodyRef={summaryBodyRef}
              summaryAppend={summaryAppend}
              onSaving={noop}
              onSaved={() => {
                queryClient.invalidateQueries({ queryKey: ["reviews"] });
              }}
            />
          {discussionSubjectId != null && owner && name && prNumber != null && (discussionQuery.data?.length ?? 0) > 0 && (
            <PrConversationRow
              subject={{ id: discussionSubjectId, owner, name, number: prNumber }}
              comments={discussionQuery.data ?? []}
              rules={discussionRules}
              onChanged={() => queryClient.invalidateQueries({ queryKey: ["pr-discussion", discussionSubjectId] })}
            />
          )}
          {focusView &&
            (focusView.focus.planned_at == null ||
              focusView.focus.level !== "off" ||
              focusView.focus.status !== "ready") && (
              <FocusDigest
                view={focusView}
                model={focusModel}
                headSha={detail.review.head_sha}
                readOnly={readOnly}
                actions={focusActions}
                onReveal={reveal}
                onJump={jumpToFile}
                onCopyToSummary={(text) => setSummaryAppend({ text, nonce: Date.now() })}
                onRegenerate={
                  focusView.focus.status === "generating"
                    ? undefined
                    : () => generateFocus.mutate({})
                }
              />
            )}
          {diffQuery.isLoading && <p className="muted">Loading diff…</p>}
          {diffQuery.isError && <p className="error">Diff failed: {String(diffQuery.error)}</p>}
          {diffQuery.data != null && visibleFileIdx != null && visibleFileIdx.size === 0 && (
            <p className="muted">No files match the filter.</p>
          )}
          {diffQuery.data != null && (
            <ReviewDiff
              files={files}
              visibleFileIdx={visibleFileIdx}
              viewType={viewType}
              detail={detail}
              threads={diffThreads}
              commentFilter={commentFilter}
              readOnly={readOnly}
              kbHandles={fileKbRef}
              searchKeysByFile={matchKeysByFile}
              searchCurrent={curMatch}
              focusModel={focusModel}
              focusActions={focusActions}
              onReveal={reveal}
              onUnreveal={unreveal}
              onOpenFilePane={openFilePane}
              blame={blame}
              blameRepo={hasClone ? blameRepo : null}
              onOpenCommit={openCommitFile}
              onOpenHistory={openHistory}
              onSaving={noop}
              onSaved={onDiffSaved}
              onCommentsChanged={onDiffCommentsChanged}
              onSendToChat={sendToChat}
              onDraftToChat={draftToChat}
            />
          )}
        </div>
        {!chatCollapsed && <div className="resize-handle" onMouseDown={startResize("right")} />}
        <ChatPanel
          reviewId={reviewId}
          paneCollapsed={chatCollapsed}
          onToggle={toggleChat}
          maximized={maximized === "right"}
          onToggleMaximize={toggleRightMaximize}
          pendingMessage={pendingChatMessage}
          onPendingConsumed={() => setPendingChatMessage(null)}
          draftMessage={pendingChatDraft}
          onDraftConsumed={() => setPendingChatDraft(null)}
        />
      </div>

      {definition && (
        <DefinitionPopover
          reviewId={reviewId}
          pin={pin}
          lookup={definition}
          diffPaths={diffPaths}
          inDiff={lineInDiff}
          onJump={jumpFromDefinition}
          onOpenFile={openFileFromDefinition}
          onClose={closeDefinition}
        />
      )}

      {filePanePath && (
        <FileViewPane
          reviewId={reviewId}
          detail={detail}
          filePath={filePanePath}
          focus={filePaneFocus}
          bodyRef={filePaneBodyRef}
          active={isActiveTab}
          pin={pin}
          diffPaths={diffPaths}
          definitionOpen={definition != null}
          onLookup={setDefinition}
          readOnly={readOnly}
          blame={blame}
          blameRepo={hasClone ? blameRepo : null}
          onToggleBlame={toggleBlame}
          onOpenCommit={openCommitFile}
          onOpenHistory={openHistory}
          onDraftToChat={draftToChat}
          onClose={() => setFilePanePath(null)}
          onSaving={noop}
          onSaved={() => {
            queryClient.invalidateQueries({ queryKey: ["review", reviewId] });
          }}
          onCommentsChanged={() =>
            queryClient.invalidateQueries({ queryKey: ["review", reviewId] })
          }
        />
      )}

      {altPane && blameRepo && detail.review.head_sha && (
        <>
          <div className="quick-view-backdrop" onClick={closeAltPane} />
          <aside className="file-view-pane">
            {altPane.kind === "history" ? (
              <FileHistoryList
                repo={blameRepo}
                sha={altPane.sha ?? detail.review.head_sha}
                path={altPane.path}
                active={isActiveTab}
                onOpenVersion={openCommitFile}
                onClose={closeAltPane}
              />
            ) : (
              <CommitFileView
                key={`${altPane.sha}:${altPane.path}`}
                repo={blameRepo}
                sha={altPane.sha}
                path={altPane.path}
                summary={altPane.summary}
                blame={blame}
                active={isActiveTab}
                onToggleBlame={toggleBlame}
                onOpenCommit={openCommitFile}
                onOpenHistory={(sha, path) => openHistory(path, sha)}
                onClose={closeAltPane}
              />
            )}
          </aside>
        </>
      )}

      {showHelp && <ShortcutHelp onClose={() => setShowHelp(false)} />}
    </section>
  );
}

export function DiffSearchBar({
  inputRef,
  placeholder = "Find in diff…",
  query,
  count,
  index,
  onChange,
  onNext,
  onPrev,
  onClose,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  placeholder?: string;
  query: string;
  count: number;
  index: number;
  onChange: (v: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}) {
  return (
    <div className="diff-search-bar">
      <input
        ref={inputRef}
        autoFocus
        className="input diff-search-input"
        placeholder={placeholder}
        value={query}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="diff-search-count">
        {count ? `${index + 1} / ${count}` : query ? "0 / 0" : ""}
      </span>
      <button className="btn-icon" title="Previous match (Shift+Enter)" disabled={!count} onClick={onPrev}>
        ↑
      </button>
      <button className="btn-icon" title="Next match (Enter)" disabled={!count} onClick={onNext}>
        ↓
      </button>
      <button className="btn-icon" title="Close (Esc)" onClick={onClose}>
        ✕
      </button>
    </div>
  );
}

/** "3 new commits", or a generic label when the count is unknown (PR targets)
 *  or only the base moved. */
export function newCommitsLabel(live: FreshnessResult | undefined, pinnedHead: string | null): string {
  const n = live?.newCommits;
  if (n != null && n > 0) return `${n} new commit${n === 1 ? "" : "s"}`;
  if (live && live.liveHeadSha === pinnedHead) return "base moved";
  return "new commits";
}

function copyPrUrl(prUrl: string) {
  navigator.clipboard.writeText(prUrl).then(
    () => toast.info("PR URL copied to clipboard"),
    (e) => toast.error(`Could not copy URL: ${String(e)}`),
  );
}

/** Opens the PR in the browser on click; right-click offers "Copy URL". */
function PrLink({
  prUrl,
  className,
  wrapClassName,
  children,
}: {
  prUrl: string;
  className: string;
  wrapClassName?: string;
  children: React.ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  return (
    <span ref={ref} className={wrapClassName ?? "pr-number-link-wrap"}>
      <button
        className={className}
        title="Open PR in browser"
        onClick={() => api.openUrl(prUrl)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuOpen(true);
        }}
      >
        {children}
      </button>
      {menuOpen && (
        <div className="btn-split-menu card" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              copyPrUrl(prUrl);
            }}
          >
            Copy URL
          </button>
        </div>
      )}
    </span>
  );
}

function ReviewHeader({
  detail,
  readOnly,
  viewType,
  setViewType,
  blame,
  onToggleBlame,
  hasClone,
  focusView,
  focusActions,
  generateFocus,
  bodyRef,
  collapsed,
  togglePrDetails,
  imageFileCount,
  diffEmpty,
}: {
  collapsed: boolean;
  diffEmpty: boolean;
  togglePrDetails: () => void;
  /** PNG/JPEG/SVG files the diff changes. */
  imageFileCount: number;
  detail: ReviewDetail;
  readOnly: boolean;
  viewType: ViewType;
  setViewType: (v: ViewType) => void;
  blame: boolean;
  onToggleBlame: () => void;
  hasClone: boolean;
  focusView: FocusView | null;
  focusActions: FocusActions;
  generateFocus: GenerateFocus;
  bodyRef: MutableRefObject<string | null>;
}) {
  const queryClient = useQueryClient();
  const closeReview = useUIStore((s) => s.closeReview);
  const openRepo = useUIStore((s) => s.openRepo);
  const focusGraph = useUIStore((s) => s.focusGraph);
  const showBoardCard = useUIStore((s) => s.showBoardCard);
  const { review, target } = detail;
  const isActiveTab = useUIStore((s) => s.activeTabId === `review-${review.id}`);
  const [showExport, setShowExport] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const targetReviewsQuery = useQuery({
    queryKey: ["target-reviews", target.id],
    queryFn: () => api.listTargetReviews(target.id),
  });
  const [showRoutines, setShowRoutines] = useState(false);
  const showRoutineRun = useUIStore((s) => s.showRoutineRun);
  const routineContextKey =
    target.kind === "github_pr" && detail.remote_owner && detail.remote_name && target.github_pr_number != null
      ? prContextKey(`${detail.remote_owner}/${detail.remote_name}`, target.github_pr_number)
      : `review:${review.id}`;
  const activeRoutineRuns = useActiveRoutineRuns().get(routineContextKey);
  const [openingWorktree, setOpeningWorktree] = useState(false);
  const openChatWorktreeInVscode = async () => {
    if (openingWorktree) return;
    setOpeningWorktree(true);
    try {
      const worktreePath = await api.ensureChatWorktree(review.id);
      await api.openInVscode(worktreePath);
      queryClient.invalidateQueries({ queryKey: ["chat-branch", review.id] });
      queryClient.invalidateQueries({ queryKey: ["worktrees", target.repo_id] });
    } catch (err) {
      toast.error(`Could not open VSCode: ${String(err)}`);
    } finally {
      setOpeningWorktree(false);
    }
  };
  const envQuery = useQuery({
    queryKey: ["environment"],
    queryFn: api.checkEnvironment,
    staleTime: Infinity,
  });
  const claudeAvailable = envQuery.data ? envQuery.data.claude != null : true;
  const aiOff = useAiDisabledReason();
  const focusGenerating = focusView?.focus.status === "generating" || generateFocus.isPending;
  const hasFocus = focusView?.focus.planned_at != null;
  const aiReviewStatus = useQuery({
    queryKey: ["ai-review-status", detail.review.id],
    queryFn: () => api.aiReviewStatus(detail.review.id),
  });
  const aiReviewRunning = aiReviewStatus.data ?? null;
  const runAiReview = useMutation({
    mutationFn: (layer: AiReviewLayer) => api.runAiReview(detail.review.id, layer),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ai-review-status", detail.review.id] }),
    onError: (e) => toast.error(`Could not start AI review:\n${String(e)}`),
  });
  const aiReviewItems: { layer: AiReviewLayer; label: string; hint: string; needsClone?: boolean }[] = [
    { layer: "explain", label: "Explain changes", hint: "Add an explanatory comment per change (a reading aid, not a review; replaces the previous explanations)" },
    { layer: "normal", label: "AI review", hint: "Standards + Spec critique and static test coverage. Findings replace the previous run's and raise the focus tiers of hidden hunks (a tiers-only focus is generated when none is fresh)" },
    { layer: "advanced", label: "AI review: advanced", hint: "The AI review plus Codex adversarial review and a measured test coverage run", needsClone: true },
  ];

  const deleteReview = useMutation({
    mutationFn: () => api.deleteReview(review.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      queryClient.invalidateQueries({ queryKey: ["target-reviews", review.target_id] });
      closeReview();
    },
  });

  const publishReview = useMutation({
    // Persist the chosen verdict (and any unsaved summary) before publishing —
    // the backend reads `review.event` from the DB to build the GitHub payload.
    mutationFn: async (event: ReviewEvent) => {
      await api.updateReview(review.id, bodyRef.current ?? review.body, event);
      return api.publishReview(review.id);
    },
    onSuccess: (_, event) => {
      invalidateReview();
      afterPublish(event, "Review published to GitHub.");
    },
    onError: (e) => toast.error(`Publish failed:\n${String(e)}`),
  });

  function invalidateReview() {
    queryClient.invalidateQueries({ queryKey: ["review", review.id] });
    queryClient.invalidateQueries({ queryKey: ["reviews"] });
    queryClient.invalidateQueries({ queryKey: ["target-reviews", review.target_id] });
  }

  // After an approval the review is done: close it. After a comment or a change
  // request the same review stays open for the next round, its sent comments now
  // shown as GitHub threads.
  function afterPublish(event: ReviewEvent | null, message: string) {
    queryClient.invalidateQueries({ queryKey: ["pr-threads", owner, name, prNumber] });
    toast.success(message);
    if (event === "approve") closeReview();
  }

  const publishPending = useMutation({
    // Persist the verdict + summary first, same as a normal publish — the pending
    // payload is built from the stored review, just with the event omitted.
    mutationFn: async (event: ReviewEvent) => {
      await api.updateReview(review.id, bodyRef.current ?? review.body, event);
      return api.publishReviewPending(review.id);
    },
    onSuccess: () => {
      invalidateReview();
      toast.success("Draft review staged on GitHub as pending.");
    },
    onError: (e) => toast.error(`Publish as draft failed:\n${String(e)}`),
  });

  const submitPending = useMutation({
    mutationFn: () => api.submitPendingReview(review.id),
    onSuccess: () => {
      invalidateReview();
      afterPublish(review.event, "Pending review submitted.");
    },
    onError: (e) => toast.error(`Submit failed:\n${String(e)}`),
  });

  const discardPending = useMutation({
    mutationFn: () => api.discardPendingReview(review.id),
    onSuccess: () => {
      invalidateReview();
      toast.info("Pending review discarded — draft unlocked.");
    },
    onError: (e) => toast.error(`Discard failed:\n${String(e)}`),
  });

  const owner = detail.remote_owner ?? null;
  const name = detail.remote_name ?? null;
  const prNumber = target.github_pr_number ?? null;
  const prMetaQuery = usePrMeta(owner, name, prNumber, isActiveTab);

  // Live head vs the review's pin. Local targets check automatically (cheap
  // git, re-run on git-changed); PR targets on Sync, plus the PR meta's head.
  const liveKey = ["review-live", target.repo_id, review.id];
  const liveQuery = useQuery({
    queryKey: liveKey,
    queryFn: () => api.refreshReview(review.id),
    enabled: target.kind === "local" && detail.local_path != null && isActiveTab,
    refetchOnWindowFocus: true,
  });
  const refreshReview = useMutation({
    mutationFn: () => api.refreshReview(review.id),
    onSuccess: (r) => {
      queryClient.setQueryData(liveKey, r);
      queryClient.invalidateQueries({ queryKey: ["review", review.id] });
      queryClient.invalidateQueries({ queryKey: ["pr-threads", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
    },
    onError: (e) => toast.error(`Sync failed:\n${String(e)}`),
  });
  const openReview = useUIStore((s) => s.openReview);
  const newReview = useMutation({
    mutationFn: () => api.newReviewOnTarget(target.id),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["target-reviews", target.id] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      openReview(r.id);
    },
    onError: (e) => toast.error(`Could not start a new review:\n${String(e)}`),
  });
  const [newCommitsOpen, setNewCommitsOpen] = useState(false);
  const [imageDiffOpen, setImageDiffOpen] = useState(false);
  const [imageDiffFile, setImageDiffFile] = useState<string | null>(null);
  const imageDiffStatus = useImageDiffStatus(review.id, imageFileCount > 0);
  const imageDiffMenu = imageDiffAction(imageDiffStatus.data, imageFileCount);
  // Asked from elsewhere (an image file's link, the "ready" toast): open the panel on this review.
  const imageDiffRequest = useImageDiffUi((s) => s.request);
  useEffect(() => {
    if (imageDiffRequest?.reviewId !== review.id) return;
    setImageDiffFile(imageDiffRequest.file);
    setImageDiffOpen(true);
    useImageDiffUi.getState().clear();
  }, [imageDiffRequest, review.id]);
  const [explainerOpen, setExplainerOpen] = useState(false);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const prArtifacts = usePrArtifacts(owner ?? "", name ?? "", prNumber ?? 0, isActiveTab);
  const artifactList = owner && name && prNumber != null ? prArtifacts.artifacts : [];
  const explainerStatus = useExplainerStatus(review.id);
  const explainerBlocked = aiOff ?? (claudeAvailable ? null : "Claude CLI not found");
  const explainerMenu = explainerAction(explainerStatus.data, explainerBlocked);
  const explainerRequest = useExplainerUi((s) => s.request);
  useEffect(() => {
    if (explainerRequest !== review.id) return;
    setExplainerOpen(true);
    useExplainerUi.getState().clear();
  }, [explainerRequest, review.id]);
  const newReviewSince = useMutation({
    mutationFn: (pin: { baseSha: string; headSha: string }) => api.newReviewSince(review.id, pin),
    onSuccess: (r) => {
      setNewCommitsOpen(false);
      queryClient.invalidateQueries({ queryKey: ["target-reviews", target.id] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      openReview(r.id);
    },
    onError: (e) => toast.error(`Could not start a review of the new commits:\n${String(e)}`),
  });
  const interdiffMetaQuery = useQuery({
    queryKey: ["interdiff-meta", review.id, review.base_sha, review.since_head_sha],
    queryFn: () => api.reviewInterdiffMeta(review.id),
    enabled: review.since_head_sha != null,
  });
  const updatePin = useMutation({
    mutationFn: (_opts?: { auto: boolean }) => api.updateReviewPin(review.id),
    onSuccess: (r, opts) => {
      queryClient.invalidateQueries({ queryKey: ["review", review.id] });
      queryClient.invalidateQueries({ queryKey: liveKey });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      if (!r.moved) {
        if (!opts?.auto) toast.info("Review is already on the latest commits.");
        return;
      }
      const { reanchored, lost, relocated } = r.reanchor;
      (lost ? toast.warning : toast.info)(
        `${opts?.auto ? "Diff was empty: " : ""}Review updated to the latest commits.${reanchored ? ` ${reanchored} comment${reanchored === 1 ? "" : "s"} moved${relocated ? ` (${relocated} found by content)` : ""}.` : ""}${lost ? ` ${lost} could not follow and are marked outdated.` : ""}`,
      );
    },
    onError: (e) => toast.error(`Update review failed:\n${String(e)}`),
  });

  const togglePrDraft = useMutation({
    mutationFn: (nextDraft: boolean) => {
      if (owner == null || name == null || prNumber == null) {
        throw new Error("missing PR identity");
      }
      return api.setPrDraft(owner, name, prNumber, nextDraft);
    },
    onMutate: async (nextDraft) => {
      const key = ["pr-meta", owner, name, prNumber];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<PrMeta>(key);
      if (previous) {
        queryClient.setQueryData<PrMeta>(key, { ...previous, isDraft: nextDraft });
      }
      return { previous };
    },
    onError: (e, _nextDraft, context) => {
      const key = ["pr-meta", owner, name, prNumber];
      if (context?.previous) queryClient.setQueryData<PrMeta>(key, context.previous);
      toast.error(`Could not update PR draft status:\n${String(e)}`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
    },
  });

  const reopenPr = useMutation({
    mutationFn: () => {
      if (owner == null || name == null || prNumber == null) {
        throw new Error("missing PR identity");
      }
      return api.reopenPr(owner, name, prNumber);
    },
    onMutate: async () => {
      const key = ["pr-meta", owner, name, prNumber];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<PrMeta>(key);
      if (previous) {
        queryClient.setQueryData<PrMeta>(key, { ...previous, state: "OPEN" });
      }
      return { previous };
    },
    onSuccess: () => toast.success("PR reopened"),
    onError: (e, _vars, context) => {
      const key = ["pr-meta", owner, name, prNumber];
      if (context?.previous) queryClient.setQueryData<PrMeta>(key, context.previous);
      toast.error(`Could not reopen PR:\n${String(e)}`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
    },
  });

  const updateBranch = useMutation({
    mutationFn: (rebase: boolean) => {
      if (owner == null || name == null || prNumber == null) {
        throw new Error("missing PR identity");
      }
      return api.updatePrBranch(owner, name, prNumber, rebase);
    },
    onSuccess: (_, rebase) => {
      toast.success(rebase ? "Branch rebased" : "Branch updated");
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
      refreshReview.mutate();
    },
    onError: (e) => toast.error(`Update branch failed:\n${String(e)}`),
  });

  const setAutoMerge = useMutation({
    mutationFn: (enable: boolean) => {
      if (owner == null || name == null || prNumber == null) {
        throw new Error("missing PR identity");
      }
      return api.setPrAutoMerge(owner, name, prNumber, enable);
    },
    onSuccess: (_, enable) => {
      toast.success(enable ? "Auto-merge enabled" : "Auto-merge disabled");
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
    },
    onError: (e) => toast.error(`Auto-merge failed:\n${String(e)}`),
  });

  // Bare GitHub approval: the local draft (comments + summary) is left untouched.
  const approveOnly = useMutation({
    mutationFn: async () => {
      if (owner == null || name == null || prNumber == null) {
        throw new Error("missing PR identity");
      }
      await api.approvePr(owner, name, prNumber);
    },
    onSuccess: () => {
      toast.success("PR approved. Draft comments not published.");
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
    },
    onError: (e) => toast.error(`Approve failed:\n${String(e)}`),
  });

  // Approve first, then enable auto-merge: if the approval fails, nothing is merged.
  const approveAndMerge = useMutation({
    mutationFn: async () => {
      if (owner == null || name == null || prNumber == null) {
        throw new Error("missing PR identity");
      }
      await approveAndAutoMerge(owner, name, prNumber, prMetaQuery.data?.autoMerge != null);
    },
    onSuccess: () => {
      toast.success("Approved, auto-merge enabled");
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
    },
    onError: (e) => {
      toast.error(`Approve & merge failed:\n${String(e)}`);
      queryClient.invalidateQueries({ queryKey: ["pr-meta", owner, name, prNumber] });
    },
  });

  // Same key as the Context tab, so tracking from either updates both.
  const boardCardQuery = useQuery({
    queryKey: ["board-card-for-pr", owner, name, prNumber],
    queryFn: () => api.boardCardForPr(owner!, name!, prNumber!),
    enabled: target.kind === "github_pr" && owner != null && name != null && prNumber != null,
  });
  const untracked = boardCardQuery.isSuccess && (boardCardQuery.data == null || boardCardQuery.data.discarded_at != null);
  const trackPr = useMutation({
    mutationFn: () => api.boardTrack(`${owner}/${name}#${prNumber}`),
    onSuccess: () => {
      toast.info("Tracked on the board");
      queryClient.invalidateQueries({ queryKey: ["board-card-for-pr", owner, name, prNumber] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
      queryClient.invalidateQueries({ queryKey: ["board-tracked"] });
      queryClient.invalidateQueries({ queryKey: ["inbox"] });
    },
    onError: (e) => toast.error(`Could not track:\n${String(e)}`),
  });

  const noCloneReason = detail.local_path ? null : "Link a local clone first";
  const defaultTerminal = useSettingsStore((s) => s.defaultTerminal);
  const tmuxTarget = useSettingsStore((s) => s.tmuxTarget);
  const tmuxSessionName = useSettingsStore((s) => s.tmuxSessionName);
  const agentSessionsQuery = useQuery({
    queryKey: ["review-agent-sessions", review.id],
    queryFn: () => api.reviewAgentSessions(review.id),
    enabled: detail.local_path != null,
    refetchInterval: isActiveTab ? 15_000 : false,
  });
  const invalidateWorktree = () => {
    queryClient.invalidateQueries({ queryKey: ["chat-branch", review.id] });
    queryClient.invalidateQueries({ queryKey: ["worktrees", target.repo_id] });
  };
  const openShell = useMutation({
    mutationFn: async () => {
      const worktreePath = await api.ensureChatWorktree(review.id);
      await api.worktreeOpenTerminal(target.repo_id, worktreePath, defaultTerminal, tmuxTarget, tmuxSessionName);
    },
    onSuccess: invalidateWorktree,
    onError: (e) => toast.error(`Could not open terminal:\n${String(e)}`),
  });
  const openAgent = useMutation({
    mutationFn: (harness?: string) =>
      api.reviewOpenAgent(review.id, defaultTerminal, tmuxTarget, tmuxSessionName, harness ?? null),
    onSuccess: () => {
      invalidateWorktree();
      queryClient.invalidateQueries({ queryKey: ["review-agent-sessions", review.id] });
      queryClient.invalidateQueries({ queryKey: ["claude-sessions"] });
    },
    onError: (e) => toast.error(`Could not open agent session:\n${String(e)}`),
  });
  const focusSession = useMutation({
    mutationFn: api.focusClaudeSession,
    onError: (e) => toast.error(`Could not focus agent session:\n${String(e)}`),
  });

  const reanchorComments = useMutation({
    mutationFn: () => api.reanchorComments(review.id),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["review", review.id] });
      (r.lost ? toast.warning : toast.info)(
        `Re-anchored ${r.reanchored}${r.relocated ? ` (${r.relocated} found by content)` : ""}, ${r.lost} could not be moved`,
      );
    },
    onError: (e) => toast.error(`Re-anchor failed:\n${String(e)}`),
  });

  const draftReplyCount = detail.comments.filter(
    (c) => c.github_thread_root_id != null,
  ).length;

  const publishDraftReplies = useMutation({
    mutationFn: () => api.publishDraftReplies(review.id),
    onSuccess: (result) => {
      invalidateReview();
      queryClient.invalidateQueries({ queryKey: ["pr-threads", owner, name, prNumber] });
      if (result.failed > 0) {
        toast.error(
          `Published ${result.published}, ${result.failed} failed:\n${result.errors.join("\n")}`,
        );
      } else {
        toast.success(
          `Published ${result.published} draft repl${result.published === 1 ? "y" : "ies"}.`,
        );
      }
    },
    onError: (e) => toast.error(`Publish draft replies failed:\n${String(e)}`),
  });

  const isPr = target.kind === "github_pr";
  const hasPrMeta = isPr && !!detail.remote_owner && !!detail.remote_name && target.github_pr_number != null;
  const pending = review.status === "published_pending";
  // Root comments publish sends (replies fold into their root; GitHub draft replies go separately).
  const publishCount = detail.comments.filter(isToPublish).length;
  const isDraft = review.status === "draft";
  const verdictLabel =
    review.event === "approve"
      ? "Approve"
      : review.event === "request_changes"
        ? "Request changes"
        : "Comment";
  const anchorsStale = detail.comments.some(
    (c) => !isDraftReply(c) && isCommentOutdated(c, review.base_sha, review.head_sha),
  );
  const live = liveQuery.data;
  const prHead = prMetaQuery.data?.headRefOid ?? null;
  const prHeadMoved = isPr && prHead != null && review.head_sha != null && prHead !== review.head_sha;
  const pinMoved = (live?.moved ?? false) || prHeadMoved;

  // A new PR review pins the mirror's head, which can lag GitHub. While the draft is still untouched
  // there is nothing to re-anchor, so follow the live head quietly instead of showing "branch moved".
  const autoPinnedHead = useRef<string | null>(null);
  const untouchedDraft = review.status === "draft" && detail.comments.length === 0;
  useEffect(() => {
    if (!prHeadMoved || !untouchedDraft || prHead == null || autoPinnedHead.current === prHead) return;
    autoPinnedHead.current = prHead;
    api
      .updateReviewPin(review.id)
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ["review", review.id] });
        queryClient.invalidateQueries({ queryKey: ["review-diff"] });
        queryClient.invalidateQueries({ queryKey: ["reviews"] });
      })
      .catch(() => {});
  }, [prHeadMoved, untouchedDraft, prHead, review.id, queryClient]);
  const emptyDiffPinned = useRef<string | null>(null);
  const liveHead = prHead ?? live?.liveHeadSha ?? null;
  const emptyDiffKey = liveHead == null ? null : `${live?.liveBaseSha ?? ""}:${liveHead}`;
  const autoUpdateEmpty =
    isDraft && diffEmpty && pinMoved && !(prHeadMoved && untouchedDraft) && !updatePin.isPending;
  useEffect(() => {
    if (!autoUpdateEmpty || emptyDiffKey == null || emptyDiffPinned.current === emptyDiffKey) return;
    emptyDiffPinned.current = emptyDiffKey;
    updatePin.mutate({ auto: true });
  }, [autoUpdateEmpty, emptyDiffKey, updatePin]);
  const movedLabel = newCommitsLabel(live, review.head_sha);
  const prUrl =
    isPr && detail.remote_owner && detail.remote_name && target.github_pr_number != null
      ? githubPrUrl(detail.remote_owner, detail.remote_name, target.github_pr_number)
      : null;
  const sourceRepo = owner && name ? `${owner}/${name}` : null;
  // The repo link selects the live PR head (falling back to the pin) in the Graph.
  const headSha = (isPr ? prHead : null) ?? review.head_sha ?? null;
  const boardCard = untracked || !boardCardQuery.data ? null : boardCardQuery.data;
  const displayRepo = detail.friendly_name?.trim() || sourceRepo;

  return (
    <header className="review-header">
      <div className="review-header-top">
        {hasPrMeta && (
          <button
            className="btn btn-ghost"
            title={collapsed ? "Show PR details" : "Hide PR details"}
            onClick={togglePrDetails}
          >
            <Icon name="chev" size={13} /> {collapsed ? "Expand" : "Collapse"}
          </button>
        )}
        <div className="review-title-wrap">
          <h2 className="review-title">
            {prUrl ? (
              <PrLink prUrl={prUrl} className="review-title-link">
                {target.title}
              </PrLink>
            ) : (
              target.title
            )}
          </h2>
          {(sourceRepo || detail.local_path) && (
            <span className="review-repo mono">
              {sourceRepo && (
                <button
                  className="review-repo-link"
                  title={headSha && detail.local_path ? `Show ${headSha.slice(0, 7)} in the ${sourceRepo} graph` : `Open ${sourceRepo}`}
                  onClick={() =>
                    headSha && detail.local_path
                      ? focusGraph({ repoId: target.repo_id, ref: null, worktree: null, sha: headSha })
                      : openRepo(target.repo_id)
                  }
                >
                  {displayRepo}
                </button>
              )}
              {prNumber != null && boardCard ? (
                <>
                  {" "}
                  <button
                    className="review-repo-link review-pr-link"
                    title="Show on the board"
                    onClick={() => showBoardCard(boardCard.id)}
                  >
                    #{prNumber}
                  </button>
                </>
              ) : prNumber != null ? (
                <span title="Not tracked on the board"> #{prNumber}</span>
              ) : null}
              {isPr && owner && name && prNumber != null && (
                <StackNav reviewId={review.id} owner={owner} name={name} number={prNumber} active={isActiveTab} />
              )}
              {boardCard && <RelatedPrSelect reviewId={review.id} card={boardCard} />}
            </span>
          )}
        </div>
        <ReviewSwitcher targetId={target.id} currentReviewId={review.id} />
        {isPr && (
          <span className="review-pr-chips">
            <PrStatusChip
              state={prMetaQuery.data ? prMetaQuery.data.state.toLowerCase() : null}
              isDraft={prMetaQuery.data?.isDraft ?? false}
              busy={togglePrDraft.isPending}
              onSetDraft={(draft) => togglePrDraft.mutate(draft)}
            />
            <CiBadge
              state={prMetaQuery.data?.ciState ? prMetaQuery.data.ciState.toLowerCase() : null}
              pr={owner && name && prNumber != null ? { owner, name, number: prNumber } : undefined}
            />
            <ReviewDecisionBadge decision={prMetaQuery.data?.reviewDecision} />
            <MergeableBadge mergeable={prMetaQuery.data?.mergeable ?? null} />
            <AutoMergeBadge
              method={prMetaQuery.data?.autoMerge?.mergeMethod ?? (prMetaQuery.data?.autoMerge ? "MERGE" : null)}
              enabledBy={prMetaQuery.data?.autoMerge?.enabledBy?.login}
            />
            <ArtifactsBadge count={artifactList.length} onClick={() => setArtifactsOpen(true)} />
          </span>
        )}
        {isPr && (
          <CommitPicker
            reviewId={review.id}
            repoId={target.repo_id}
            headSha={review.head_sha}
            hasClone={detail.local_path != null}
          />
        )}
        <ViewOptionsMenu
          viewType={viewType}
          setViewType={setViewType}
          blame={blame}
          onToggleBlame={onToggleBlame}
          blameDisabledReason={hasClone ? null : NO_CLONE}
          focusView={focusView}
          focusActions={focusActions}
          generateFocus={generateFocus}
          claudeAvailable={claudeAvailable}
        />
        {imageFileCount > 0 && (
          <button
            className="btn"
            disabled={imageDiffMenu.disabled}
            title={imageDiffMenu.title}
            onClick={() =>
              imageDiffMenu.viewOnly
                ? (setImageDiffFile(null), setImageDiffOpen(true))
                : openImageDiffs(review.id, imageDiffStatus.data?.state)
            }
          >
            {imageDiffStatus.data?.state === "running" && <span className="spinner" />} {imageDiffMenu.label}
          </button>
        )}
        <button
          className="btn"
          disabled={explainerMenu.disabled}
          title={explainerMenu.title}
          onClick={() => (explainerMenu.viewOnly ? setExplainerOpen(true) : void runExplainer(review.id, queryClient))}
        >
          {explainerStatus.data?.state === "running" && <span className="spinner" />} {explainerMenu.label}
        </button>
        {pinMoved && (
          <span className="head-moved">
            <UpdateReviewButton
              warning={
                isDraft
                  ? `${movedLabel}: the branch moved since this review's commits. Update review moves it to the latest commits and re-anchors its comments.`
                  : `${movedLabel}: the branch moved since the commits this review was written against.`
              }
              busy={updatePin.isPending || newReviewSince.isPending}
              canUpdate={isDraft}
              canQuickView={isPr}
              onUpdate={() => updatePin.mutate()}
              onQuickView={() => setNewCommitsOpen(true)}
            />
            {newCommitsOpen && (
              <NewCommitsQuickView
                reviewId={review.id}
                headSha={review.head_sha}
                busy={newReviewSince.isPending}
                onClose={() => setNewCommitsOpen(false)}
                onCreate={(pin) => newReviewSince.mutate(pin)}
              />
            )}
          </span>
        )}
        {review.since_head_sha != null && (
          <span className="head-moved">
            <span
              className="head-moved-badge"
              title={
                interdiffMetaQuery.data?.approximate
                  ? "The branch was rebased and the earlier changes could not be replayed cleanly, so this diff may include upstream changes or miss some context."
                  : interdiffMetaQuery.data?.rebased
                    ? "The branch was rebased: upstream changes are filtered out, only the author's changes since the earlier review are shown."
                    : "Only the commits added since the earlier review are shown."
              }
            >
              Changes since {review.since_head_sha.slice(0, 7)}
              {interdiffMetaQuery.data?.rebased ? " (rebased)" : ""}
              {interdiffMetaQuery.data?.approximate ? " ⚠ approximate" : ""}
            </span>
          </span>
        )}
        {anchorsStale && (
          <span className="head-moved">
            <span
              className="head-moved-badge"
              title="Some comments were written against other commits than this review's — they may no longer line up with the code. Re-anchor them from the review actions menu."
            >
              {reanchorComments.isPending ? "Re-anchoring…" : "⚠ outdated comments"}
            </span>
          </span>
        )}
        {isPr && draftReplyCount > 0 && (
          <button
            className="btn btn-primary"
            disabled={publishDraftReplies.isPending}
            title="Post all draft replies to their GitHub threads"
            onClick={() => publishDraftReplies.mutate()}
          >
            {publishDraftReplies.isPending
              ? "Publishing…"
              : `Publish ${draftReplyCount} draft repl${draftReplyCount === 1 ? "y" : "ies"}`}
          </button>
        )}
        <FixupReviewActions detail={detail} bodyRef={bodyRef} />
        {isPr && isDraft && (
          <PublishButton
            pending={publishReview.isPending}
            draftPending={publishPending.isPending}
            commentCount={publishCount}
            onPublish={(event) => publishReview.mutate(event)}
            onPublishDraft={(event) => publishPending.mutate(event)}
            approvePending={approveOnly.isPending}
            onApproveOnly={() => approveOnly.mutate()}
          />
        )}
        {isPr && pending && (
          <>
            <button
              className="btn btn-primary"
              disabled={submitPending.isPending}
              title="Submit the pending review to the PR with the stored verdict"
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: "Submit review",
                    message: `Submit the pending review to the PR with verdict “${verdictLabel}”? This cannot be undone.`,
                    confirmLabel: "Submit review",
                    danger: true,
                  })
                )
                  submitPending.mutate();
              }}
            >
              {submitPending.isPending ? (
                <>
                  <span className="spinner" /> Submitting…
                </>
              ) : (
                "Submit review"
              )}
            </button>
            <button
              className="btn"
              disabled={discardPending.isPending}
              title="Delete the pending review from GitHub; your local draft is kept"
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: "Discard pending review",
                    message:
                      "Delete the pending review from GitHub? Your local draft is kept and unlocked.",
                    confirmLabel: "Discard pending review",
                    danger: true,
                  })
                )
                  discardPending.mutate();
              }}
            >
              {discardPending.isPending ? "Discarding…" : "Discard pending review"}
            </button>
          </>
        )}
        {aiReviewRunning && (
          <span className="muted" title={`AI review (${aiReviewRunning}) running in the background`}>
            <span className="spinner" /> AI review…
          </span>
        )}
        {activeRoutineRuns && activeRoutineRuns.length > 0 && (
          <button
            className="badge routine-badge"
            title={activeRoutineRuns.map((r) => `${r.routine_name}: ${r.status}`).join("\n")}
            onClick={() => showRoutineRun(activeRoutineRuns[0].id)}
          >
            ⚙ {activeRoutineRuns.length === 1 ? activeRoutineRuns[0].routine_name : `${activeRoutineRuns.length} routines`}
          </button>
        )}
        <KebabMenu title="Review actions">
          {(close) => {
            const run = (fn: () => void) => () => {
              close();
              fn();
            };
            const prOpen = prMetaQuery.data?.state === "OPEN";
            const updateDisabledReason = !prMetaQuery.data
              ? "Loading PR status…"
              : !prOpen
                ? "PR is not open"
                : prMetaQuery.data.mergeStateStatus !== "BEHIND"
                  ? "Branch is up to date"
                  : !prMetaQuery.data.viewerCanUpdateBranch
                    ? "You can't update this branch"
                    : null;
            const autoMergeOn = prMetaQuery.data?.autoMerge != null;
            const autoMergeDisabledReason = !prMetaQuery.data
              ? "Loading PR status…"
              : !prOpen
                ? "PR is not open"
                : prMetaQuery.data.isDraft && !autoMergeOn
                  ? "Draft PRs can't be merged"
                  : null;
            const toggleAutoMerge = async () => {
              close();
              if (autoMergeOn) {
                setAutoMerge.mutate(false);
                return;
              }
              if (
                await confirmDialog({
                  title: "Enable auto-merge",
                  message: `Squash-merge #${prNumber} "${target.title}" and delete its branch once all requirements pass?`,
                  confirmLabel: "Enable auto-merge",
                })
              )
                setAutoMerge.mutate(true);
            };
            const doApproveAndMerge = async () => {
              close();
              if (
                await confirmDialog({
                  title: "Approve & merge",
                  message: `Approve #${prNumber} "${target.title}", then squash-merge it and delete its branch once all requirements pass?`,
                  confirmLabel: "Approve & merge",
                })
              )
                approveAndMerge.mutate();
            };
            return (
              <>
                {prUrl && (
                  <button role="menuitem" onClick={run(() => copyPrUrl(prUrl))}>
                    Copy PR URL
                  </button>
                )}
                <button
                  role="menuitem"
                  disabled={readOnly || refreshReview.isPending}
                  title={
                    readOnly
                      ? "Published reviews cannot be synced"
                      : "Sync the PR and check the branch for new commits (the review stays on its commits until you update it)"
                  }
                  onClick={run(() => refreshReview.mutate())}
                >
                  {refreshReview.isPending ? "Syncing…" : "Sync now"}
                </button>
                {isPr && (
                  <>
                    {untracked && (
                      <button
                        role="menuitem"
                        disabled={trackPr.isPending}
                        title="Track this PR on the board"
                        onClick={run(() => trackPr.mutate())}
                      >
                        Track on board
                      </button>
                    )}
                    <button
                      role="menuitem"
                      disabled={autoMergeDisabledReason != null || setAutoMerge.isPending}
                      title={autoMergeDisabledReason ?? undefined}
                      onClick={toggleAutoMerge}
                    >
                      {autoMergeOn ? "Disable auto-merge" : "Enable auto-merge (squash)"}
                    </button>
                    <button
                      role="menuitem"
                      disabled={autoMergeDisabledReason != null || approveAndMerge.isPending}
                      title={autoMergeDisabledReason ?? "Approve the PR and enable auto-merge (squash)"}
                      onClick={doApproveAndMerge}
                    >
                      {approveAndMerge.isPending ? "Approving…" : "🚀 Approve & merge"}
                    </button>
                    {prMetaQuery.data?.state === "CLOSED" && (
                      <button
                        role="menuitem"
                        disabled={reopenPr.isPending}
                        onClick={run(() => reopenPr.mutate())}
                      >
                        {reopenPr.isPending ? "Reopening…" : "Reopen PR"}
                      </button>
                    )}
                    <button
                      role="menuitem"
                      disabled={!prOpen || togglePrDraft.isPending}
                      title={prOpen ? undefined : "PR is not open"}
                      onClick={run(() => togglePrDraft.mutate(!prMetaQuery.data!.isDraft))}
                    >
                      {prMetaQuery.data?.isDraft ? "Mark ready for review" : "Convert to draft"}
                    </button>
                    <button
                      role="menuitem"
                      disabled={updateDisabledReason != null || updateBranch.isPending}
                      title={updateDisabledReason ?? undefined}
                      onClick={run(() => updateBranch.mutate(false))}
                    >
                      Update branch (merge)
                    </button>
                    <button
                      role="menuitem"
                      disabled={updateDisabledReason != null || updateBranch.isPending}
                      title={updateDisabledReason ?? undefined}
                      onClick={run(() => updateBranch.mutate(true))}
                    >
                      Update branch (rebase)
                    </button>
                    <hr className="btn-split-menu-separator" />
                  </>
                )}
                {hasFocus && (
                  <button
                    role="menuitem"
                    disabled={aiOff != null || !claudeAvailable || focusGenerating}
                    title={
                      aiOff ??
                      (claudeAvailable ? "Tier every hunk again with AI (default chat model)" : "Claude CLI not found")
                    }
                    onClick={run(() => generateFocus.mutate({}))}
                  >
                    Regenerate AI focus
                  </button>
                )}
                <button
                  role="menuitem"
                  disabled={aiOff != null}
                  title={aiOff ?? "Run a routine (e.g. babysit) on this review"}
                  onClick={run(() => setShowRoutines(true))}
                >
                  Routines…
                </button>
                {aiReviewItems.map((item) => {
                  const disabledReason = aiOff
                    ? aiOff
                    : !claudeAvailable
                    ? "Claude CLI not found"
                    : readOnly
                      ? "Published reviews cannot be edited"
                      : aiReviewRunning
                        ? `AI review (${aiReviewRunning}) running…`
                        : item.needsClone
                          ? noCloneReason
                          : null;
                  return (
                    <button
                      key={item.layer}
                      role="menuitem"
                      disabled={disabledReason != null || runAiReview.isPending}
                      title={disabledReason ?? item.hint}
                      onClick={run(() => runAiReview.mutate(item.layer))}
                    >
                      {aiReviewRunning === item.layer ? (
                        <>
                          <span className="spinner" /> {item.label}…
                        </>
                      ) : (
                        item.label
                      )}
                    </button>
                  );
                })}
                <button
                  role="menuitem"
                  disabled={readOnly || !anchorsStale || reanchorComments.isPending}
                  title={
                    readOnly
                      ? "Published reviews cannot be re-anchored"
                      : !anchorsStale
                        ? "All comments are on this review's commits"
                        : "Move comments onto this review's commits and clear outdated badges"
                  }
                  onClick={run(() => reanchorComments.mutate())}
                >
                  Re-anchor comments
                </button>
                <button
                  role="menuitem"
                  disabled={newReview.isPending}
                  title="Start another draft review on this PR, alongside the existing ones"
                  onClick={run(() => newReview.mutate())}
                >
                  New review
                </button>
                {(targetReviewsQuery.data?.length ?? 0) > 1 && (
                  <button
                    role="menuitem"
                    disabled={readOnly}
                    title={readOnly ? "Published reviews cannot be edited" : "Copy comments from an earlier review on this PR"}
                    onClick={run(() => setShowImport(true))}
                  >
                    Import comments…
                  </button>
                )}
                <hr className="btn-split-menu-separator" />
                <button
                  role="menuitem"
                  disabled={noCloneReason != null || openingWorktree}
                  title={noCloneReason ?? "Open the chat worktree in VSCode"}
                  onClick={run(openChatWorktreeInVscode)}
                >
                  Open in VSCode
                </button>
                <button
                  role="menuitem"
                  disabled={noCloneReason != null || openShell.isPending}
                  title={noCloneReason ?? "Open a shell in the chat worktree"}
                  onClick={run(() => openShell.mutate())}
                >
                  Open in terminal
                </button>
                <AgentSessionItems
                  sessions={agentSessionsQuery.data ?? []}
                  busy={openAgent.isPending || focusSession.isPending}
                  disabledReason={noCloneReason ?? (claudeAvailable ? null : "Claude CLI not found")}
                  close={close}
                  onFocus={(id) => focusSession.mutate(id)}
                  onOpenNew={(harness) => openAgent.mutate(harness)}
                />
                <hr className="btn-split-menu-separator" />
                <button role="menuitem" onClick={run(() => setShowExport(true))}>
                  Export…
                </button>
                <hr className="btn-split-menu-separator" />
                <button
                  role="menuitem"
                  className="danger"
                  disabled={pending}
                  title={
                    pending
                      ? "Discard the pending GitHub review before deleting this review"
                      : "Delete this review and all its comments"
                  }
                  onClick={async () => {
                    close();
                    if (
                      await confirmDialog({
                        title: "Delete review",
                        message: "Delete this review and all its comments?",
                        confirmLabel: "Delete",
                        danger: true,
                      })
                    )
                      deleteReview.mutate();
                  }}
                >
                  Delete review
                </button>
              </>
            );
          }}
        </KebabMenu>
      </div>

      {imageDiffOpen && (
        <ImageDiffPane reviewId={review.id} initialFile={imageDiffFile} onClose={() => setImageDiffOpen(false)} />
      )}
      {explainerOpen && (
        <ExplainerPane reviewId={review.id} blocked={explainerBlocked} onClose={() => setExplainerOpen(false)} />
      )}
      {artifactsOpen && artifactList.length > 0 && (
        <ArtifactPane
          artifacts={artifactList}
          prUrl={prMetaQuery.data?.url ?? null}
          head={prMetaQuery.data?.headRefOid ?? review.head_sha ?? null}
          onClose={() => setArtifactsOpen(false)}
        />
      )}
      {showRoutines && (
        <RoutineLaunchModal kind="review" id={String(review.id)} title={target.title} onClose={() => setShowRoutines(false)} />
      )}

      {showImport && (
        <ImportCommentsDialog reviewId={review.id} targetId={target.id} onClose={() => setShowImport(false)} />
      )}

      {showExport && (
        <ExportModal
          reviewId={review.id}
          title={target.title}
          repoPath={detail.local_path}
          onClose={() => setShowExport(false)}
          onExported={() => {
            queryClient.invalidateQueries({ queryKey: ["review", review.id] });
            queryClient.invalidateQueries({ queryKey: ["reviews"] });
          }}
        />
      )}

      {!collapsed && hasPrMeta && (
        <PrMetaPanel
          owner={detail.remote_owner!}
          name={detail.remote_name!}
          number={target.github_pr_number!}
          active={isActiveTab}
          repoId={detail.local_path ? target.repo_id : null}
        />
      )}
    </header>
  );
}

function prThreadCtxOf(detail: ReviewDetail): PrThreadCtx | null {
  return detail.remote_owner && detail.remote_name && detail.target.github_pr_number != null
    ? { owner: detail.remote_owner, name: detail.remote_name, number: detail.target.github_pr_number }
    : null;
}

function draftRepliesByRootOf(comments: Comment[]): Map<number, Comment[]> {
  const map = new Map<number, Comment[]>();
  for (const c of comments) {
    if (c.github_thread_root_id == null) continue;
    const arr = map.get(c.github_thread_root_id) ?? [];
    arr.push(c);
    map.set(c.github_thread_root_id, arr);
  }
  return map;
}

const RemovedFileComments = memo(function RemovedFileComments({
  files,
  detail,
  threads,
  commentFilter,
  readOnly,
  onSaving,
  onSaved,
  onCommentsChanged,
  onDraftToChat,
}: {
  files: FileData[];
  detail: ReviewDetail;
  threads: PrThread[];
  commentFilter: CommentFilter;
  readOnly: boolean;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
  onDraftToChat?: (text: string) => void;
}) {
  const groups = useMemo(() => {
    const inDiff = new Set(files.map(fileDisplayPath));
    const byPath = new Map<string, { local: CommentThread[]; github: PrThread[] }>();
    const groupOf = (path: string) => {
      let g = byPath.get(path);
      if (!g) {
        g = { local: [], github: [] };
        byPath.set(path, g);
      }
      return g;
    };
    const local = detail.comments.filter(
      (c) => !inDiff.has(c.file_path) && c.origin !== "file_view" && !isDraftReply(c),
    );
    for (const t of groupThreads(local)) {
      if (matchesCommentFilter(localCommentItem(t.root), commentFilter)) groupOf(t.root.file_path).local.push(t);
    }
    for (const t of threads) {
      if (t.path && !inDiff.has(t.path) && t.comments.length > 0) groupOf(t.path).github.push(t);
    }
    return [...byPath.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [files, detail.comments, threads, commentFilter]);
  const threadCtx = prThreadCtxOf(detail);
  const draftRepliesByRoot = useMemo(() => draftRepliesByRootOf(detail.comments), [detail.comments]);

  if (groups.length === 0) return null;
  return (
    <div className="diff-file removed-file-comments">
      <div className="diff-file-header">
        <span className="file-path-group">
          <span className="file-path">Comments on files no longer in the diff</span>
        </span>
      </div>
      {groups.map(([path, g]) => (
        <div key={path} className="removed-file-group">
          <p className="removed-file-path" title={path}>{path}</p>
          {g.local.map((t) => (
            <ThreadItem
              key={t.root.id}
              thread={t}
              headSha={detail.review.head_sha}
              baseSha={detail.review.base_sha}
              readOnly={readOnly}
              canReply={false}
              onThreadToChat={onDraftToChat}
              onSaving={onSaving}
              onSaved={onSaved}
              onCommentsChanged={onCommentsChanged}
            />
          ))}
          {g.github.map((t) => (
            <GithubThread
              key={t.id}
              thread={t}
              ctx={threadCtx}
              reviewId={detail.review.id}
              draftReplies={draftRepliesByRoot.get(t.comments[0]?.databaseId ?? -1)}
              readOnly={readOnly}
              onCommentsChanged={onCommentsChanged}
              onSendToChat={onDraftToChat}
            />
          ))}
        </div>
      ))}
    </div>
  );
});

const ReviewDiff = memo(function ReviewDiff({
  files,
  visibleFileIdx,
  viewType,
  detail,
  threads,
  commentFilter,
  readOnly,
  kbHandles,
  searchKeysByFile,
  searchCurrent,
  focusModel,
  focusActions,
  onReveal,
  onUnreveal,
  onOpenFilePane,
  blame,
  blameRepo,
  onOpenCommit,
  onOpenHistory,
  onSaving,
  onSaved,
  onCommentsChanged,
  onSendToChat,
  onDraftToChat,
}: {
  files: FileData[];
  /** Indices to render; `null` means render everything (no type filter active). */
  visibleFileIdx: Set<number> | null;
  viewType: ViewType;
  detail: ReviewDetail;
  threads: PrThread[];
  commentFilter: CommentFilter;
  readOnly: boolean;
  kbHandles: MutableRefObject<Map<number, FileKbHandle>>;
  searchKeysByFile: Map<number, Set<string>>;
  searchCurrent: DiffMatch | null;
  focusModel: FileFocus[] | null;
  focusActions: FocusActions;
  onReveal: (ids: string[]) => void;
  onUnreveal: (ids: string[]) => void;
  onOpenFilePane: (path: string) => void;
  blame: boolean;
  /** `null` without a local clone: blame and history are unavailable. */
  blameRepo: BlameRepo | null;
  onOpenCommit: OpenCommitFile;
  onOpenHistory: (path: string) => void;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
  onSendToChat?: (msg: string) => void;
  onDraftToChat?: (text: string) => void;
}) {
  return (
    <div className="diff-files">
      {files.map((file, index) => {
        if (visibleFileIdx != null && !visibleFileIdx.has(index)) return null;
        return (
          <FileReview
            key={`${file.oldRevision}-${file.newRevision}-${index}`}
            index={index}
            file={file}
            viewType={viewType}
            detail={detail}
            threads={threads}
            commentFilter={commentFilter}
            readOnly={readOnly}
            kbHandles={kbHandles}
            searchKeys={searchKeysByFile.get(index)}
            searchCurrentKey={
              searchCurrent?.fileIndex === index ? searchCurrent.changeKey : null
            }
            focus={focusModel?.[index] ?? null}
            focusActions={focusActions}
            onReveal={onReveal}
            onUnreveal={onUnreveal}
            onOpenFilePane={onOpenFilePane}
            blame={blame}
            blameRepo={blameRepo}
            onOpenCommit={onOpenCommit}
            onOpenHistory={onOpenHistory}
            onSaving={onSaving}
            onSaved={onSaved}
            onCommentsChanged={onCommentsChanged}
            onSendToChat={onSendToChat}
            onDraftToChat={onDraftToChat}
          />
        );
      })}
      <RemovedFileComments
        files={files}
        detail={detail}
        threads={threads}
        commentFilter={commentFilter}
        readOnly={readOnly}
        onSaving={onSaving}
        onSaved={onSaved}
        onCommentsChanged={onCommentsChanged}
        onDraftToChat={onDraftToChat}
      />
    </div>
  );
});

interface Selection {
  side: Side;
  anchorLine: number;
  focusLine: number;
  focusKey: string;
}

const FileReview = memo(function FileReview({
  index,
  file,
  viewType,
  detail,
  threads,
  commentFilter,
  readOnly,
  kbHandles,
  searchKeys,
  searchCurrentKey,
  focus,
  focusActions,
  onReveal,
  onUnreveal,
  onOpenFilePane,
  blame,
  blameRepo,
  onOpenCommit,
  onOpenHistory,
  onSaving,
  onSaved,
  onCommentsChanged,
  onSendToChat,
  onDraftToChat,
}: {
  index: number;
  file: FileData;
  viewType: ViewType;
  detail: ReviewDetail;
  threads: PrThread[];
  commentFilter: CommentFilter;
  readOnly: boolean;
  kbHandles: MutableRefObject<Map<number, FileKbHandle>>;
  searchKeys: Set<string> | undefined;
  searchCurrentKey: string | null;
  focus: FileFocus | null;
  focusActions: FocusActions;
  onReveal: (ids: string[]) => void;
  onUnreveal: (ids: string[]) => void;
  onOpenFilePane: (path: string) => void;
  blame: boolean;
  blameRepo: BlameRepo | null;
  onOpenCommit: OpenCommitFile;
  onOpenHistory: (path: string) => void;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
  onSendToChat?: (msg: string) => void;
  onDraftToChat?: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const reviewId = detail.review.id;
  const path = fileDisplayPath(file);
  const threadCtx = prThreadCtxOf(detail);

  // Local draft replies to GitHub threads, keyed by the target thread's root
  // databaseId. Rendered alongside the ephemeral GitHub thread they target.
  const draftRepliesByRoot = useMemo(() => draftRepliesByRootOf(detail.comments), [detail.comments]);

  const isDeleted = file.type === "delete";
  const isRaster = isRasterImagePath(path);
  const isBinary = file.isBinary || isRaster;
  const imageDiffStatus = useImageDiffStatus(reviewId, isRaster);
  const [openingInVscode, setOpeningInVscode] = useState(false);
  const openInChatWorktree = async () => {
    if (isDeleted || openingInVscode) return;
    setOpeningInVscode(true);
    try {
      const worktreePath = await api.ensureChatWorktree(detail.review.id);
      await api.openInVscode(worktreePath, path);
    } catch (err) {
      toast.error(`Could not open file:\n${String(err)}`);
    } finally {
      setOpeningInVscode(false);
    }
  };

  // The .diff-file element; scoped queries for the keyboard line cursor scroll
  // to *this* file's `.kb-focus` row, never another (hidden) tab's duplicate.
  const rootRef = useRef<HTMLDivElement>(null);
  // The j/k line cursor, local so its churn never re-renders the diff subtree of
  // other files. Exposed to ReviewView's dispatcher through the registry handle.
  const [kbFocusKey, setKbFocusKey] = useState<string | null>(null);

  // Hunks the user has expanded sit alongside the parsed ones; this state feeds
  // BOTH rendering and anchoring so revealed lines are clickable/commentable.
  // Ephemeral by design — reparsing (a new diff) resets it.
  const [hunks, setHunks] = useState<HunkData[]>(file.hunks);
  useEffect(() => {
    setHunks(file.hunks);
    setKbFocusKey(null);
  }, [file]);
  const [rawSource, setRawSource] = useState<string | null>(null);
  const [expanding, setExpanding] = useState(false);
  const [expandError, setExpandError] = useState<string | null>(null);

  // react-diff-view's expansion math works in OLD/LEFT line numbers, so the raw
  // source must be the base file. Added/deleted/binary files have no usable base
  // side. For GitHub-PR targets LEFT is the merge-base blob, served via the
  // backend's base_sha (lazily backfilled) + contents-API fallback.
  const canExpand =
    file.type !== "add" && file.type !== "delete" && !isBinary;

  const ensureSource = useCallback(async (): Promise<string | null> => {
    if (rawSource != null) return rawSource;
    setExpanding(true);
    try {
      const src = await api.fileSource(detail.review.id, file.oldPath, "LEFT");
      setRawSource(src);
      return src;
    } catch (e) {
      setExpandError(String(e));
      return null;
    } finally {
      setExpanding(false);
    }
  }, [rawSource, detail.review.id, file.oldPath]);

  const expandBetween = useCallback(
    async (prev: HunkData, next: HunkData, n: number) => {
      const src = await ensureSource();
      if (src == null) return;
      const gapStart = prev.oldStart + prev.oldLines;
      const gapEnd = gapStart + getCollapsedLinesCountBetween(prev, next);
      const end = Math.min(gapStart + n, gapEnd);
      setHunks((h) => expandFromRawCode(h, src, gapStart, end));
    },
    [ensureSource],
  );

  // Edge expansion ranges are computed inside the setHunks updater from the
  // updater's own `h` (current first/last hunk): `await ensureSource()` yields,
  // so hunks may have changed (another expander clicked) by the time we run.
  const expandLeading = useCallback(
    async (n: number) => {
      const src = await ensureSource();
      if (src == null) return;
      setHunks((h) => {
        if (h.length === 0) return h;
        const [start, end] = leadingExpandRange(h[0], n);
        return start < end ? expandFromRawCode(h, src, start, end) : h;
      });
    },
    [ensureSource],
  );

  const expandTrailing = useCallback(
    async (n: number) => {
      const src = await ensureSource();
      if (src == null) return;
      setHunks((h) => {
        if (h.length === 0) return h;
        const [start, end] = trailingExpandRange(h[h.length - 1], sourceLineCount(src), n);
        return start < end ? expandFromRawCode(h, src, start, end) : h;
      });
    },
    [ensureSource],
  );

  // null until the base source is fetched — the trailing gap size is unknown.
  const oldLineCount = useMemo(
    () => (rawSource == null ? null : sourceLineCount(rawSource)),
    [rawSource],
  );

  const { metaByKey, keyByAnchor } = useMemo(
    () => indexFile({ ...file, hunks }),
    [file, hunks],
  );
  const markEditsEnabled = useSettingsStore((s) => s.markEdits);
  const largeDiffMaxLines = useSettingsStore((s) => s.largeDiffMaxLines);
  const overLimit = useMemo(() => exceedsDiffLimit(file, largeDiffMaxLines), [file, largeDiffMaxLines]);
  // An SVG is only collapsed by default; one over the line limit can't be shown at all.
  const [showSvgAnyway, setShowSvgAnyway] = useState(false);
  const tooLarge = useMemo(
    () => overLimit || (isLargeDiff(file, largeDiffMaxLines) && !showSvgAnyway),
    [file, largeDiffMaxLines, overLimit, showSvgAnyway],
  );
  const [selection, setSelection] = useState<Selection | null>(null);
  const viewed = detail.viewed_files.includes(path);
  const syntaxReady = useSyntaxReady(languageForPath(path));
  const tokens = useMemo(
    () =>
      tooLarge || viewed
        ? undefined
        : tokenizeFile({ ...file, hunks }, { markEditsMaxChanges: markEditsEnabled ? undefined : 0 }),
    [file, hunks, markEditsEnabled, tooLarge, viewed, syntaxReady],
  );
  const [fileComposerOpen, setFileComposerOpen] = useState(false);

  // indexFile walks hunks (and user-expanded context) in document order, so the
  // map's key order is the visible top-to-bottom line order j/k steps through.
  const orderedKeys = useMemo(() => [...metaByKey.keys()], [metaByKey]);

  // Register this file's keyboard handle. Dep-less so it always closes over the
  // latest state/handlers; cleaned up by index on unmount.
  useEffect(() => {
    const handle: FileKbHandle = {
      moveCursor: (d) => {
        if (viewed || tooLarge) return; // FileBody isn't rendered, nothing to outline
        setKbFocusKey((cur) => moveCursorKey(orderedKeys, cur, d));
      },
      openComposer: () => {
        if (readOnly || !kbFocusKey) return;
        const meta = metaByKey.get(kbFocusKey);
        if (!meta) return;
        setSelection({
          side: meta.side,
          anchorLine: meta.line,
          focusLine: meta.line,
          focusKey: kbFocusKey,
        });
      },
      clearCursor: () => {
        if (selection) {
          setSelection(null);
          return true;
        }
        if (kbFocusKey) {
          setKbFocusKey(null);
          return true;
        }
        return false;
      },
    };
    kbHandles.current.set(index, handle);
    return () => void kbHandles.current.delete(index);
  });

  // Focused-row outline, same generateLineClassName API the full-file pane uses.
  // Works in unified and split (split rows carry both sides' changes).
  const generateLineClassName = useCallback(
    ({
      changes,
      defaultGenerate,
    }: {
      changes: ChangeData[];
      defaultGenerate: () => string;
    }): string | undefined => {
      const keyed = (k: string | null | undefined) =>
        k != null && changes.some((c) => c != null && changeKeyOf(c) === k);
      const extra: string[] = [];
      if (keyed(kbFocusKey)) extra.push("kb-focus");
      if (searchKeys && changes.some((c) => c != null && searchKeys.has(changeKeyOf(c))))
        extra.push("search-match");
      if (keyed(searchCurrentKey)) extra.push("search-current");
      return [defaultGenerate(), ...extra].filter(Boolean).join(" ") || undefined;
    },
    [kbFocusKey, searchKeys, searchCurrentKey],
  );

  // Keep the cursor in view. Scope to rootRef — never document — since hidden
  // tabs render duplicate `#file-N` subtrees.
  useEffect(() => {
    if (kbFocusKey == null) return;
    rootRef.current
      ?.querySelector(".kb-focus")
      ?.scrollIntoView({ block: "nearest" });
  }, [kbFocusKey]);

  const setViewed = useMutation({
    mutationFn: (v: boolean) => api.setFileViewed(reviewId, path, v),
    onMutate: async (v: boolean) => {
      const key = ["review", reviewId];
      await queryClient.cancelQueries({ queryKey: key });
      const prev = queryClient.getQueryData<ReviewDetail>(key);
      queryClient.setQueryData<ReviewDetail>(key, (old) =>
        old
          ? {
              ...old,
              viewed_files: v
                ? [...old.viewed_files, path]
                : old.viewed_files.filter((p) => p !== path),
            }
          : old,
      );
      return { prev };
    },
    onError: (err, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["review", reviewId], ctx.prev);
      toast.error(String(err));
    },
  });

  // Comments attached to the whole file rather than a specific line, grouped into
  // threads so pre-existing replies to file comments still nest (no reply
  // affordance on these per spec).
  const fileComments = useMemo(
    () =>
      groupThreads(
        detail.comments.filter((c) => c.file_path === path && c.subject_type === "file"),
      ).filter((t) => matchesCommentFilter(localCommentItem(t.root), commentFilter)),
    [detail.comments, path, commentFilter],
  );

  // Group this file's line comments into threads, then key each thread by the
  // root's anchor.
  const { commentsByKey, orphans } = useMemo(() => {
    const byKey = new Map<string, CommentThread[]>();
    const orphan: CommentThread[] = [];
    const lineComments = detail.comments.filter(
      (c) =>
        c.file_path === path &&
        c.subject_type !== "file" &&
        c.origin !== "file_view" && // shown in the full-file pane, not the diff
        !isDraftReply(c), // rendered inside its GitHub thread instead
    );
    for (const thread of groupThreads(lineComments)) {
      if (!matchesCommentFilter(localCommentItem(thread.root), commentFilter)) continue;
      const key = keyByAnchor.get(`${thread.root.side}:${thread.root.line}`);
      if (!key) {
        orphan.push(thread);
        continue;
      }
      const arr = byKey.get(key) ?? [];
      arr.push(thread);
      byKey.set(key, arr);
    }
    return { commentsByKey: byKey, orphans: orphan };
  }, [detail.comments, path, keyByAnchor, commentFilter]);

  // Existing GitHub review threads on this file: anchored ones become inline
  // widgets, the rest (outdated, file-level, or off the current diff) drop into
  // a "from GitHub" orphan block. Read-only — never converted to comment rows.
  const { byKey: threadsByKey, orphans: orphanThreads } = useMemo(() => {
    const fileThreads = threads.filter((t) => t.path === path);
    return anchorByLine(
      fileThreads,
      (t) => ({ side: t.diffSide ?? "", line: t.line }),
      keyByAnchor,
    );
  }, [threads, path, keyByAnchor]);

  // Click a line to start a 1-line selection; shift-click another line on the
  // same side to extend it into a range (the composer sits on the focus line).
  const onLineClick = (
    args: { change: ChangeData | null },
    event: React.MouseEvent,
  ) => {
    if (readOnly || !args.change) return;
    const key = changeKeyOf(args.change);
    const meta = metaByKey.get(key);
    if (!meta) return;
    setSelection((prev) => {
      if (event?.shiftKey && prev && prev.side === meta.side) {
        return { ...prev, focusLine: meta.line, focusKey: key };
      }
      return { side: meta.side, anchorLine: meta.line, focusLine: meta.line, focusKey: key };
    });
  };

  const range = selection
    ? {
        lo: Math.min(selection.anchorLine, selection.focusLine),
        hi: Math.max(selection.anchorLine, selection.focusLine),
      }
    : null;

  // Highlight every change inside the selected range (used by react-diff-view).
  const selectedChanges = useMemo(() => {
    if (!selection || !range) return [];
    const keys: string[] = [];
    for (const [k, m] of metaByKey) {
      if (m.side === selection.side && m.line >= range.lo && m.line <= range.hi) keys.push(k);
    }
    return keys;
  }, [selection, range, metaByKey]);

  // A suggestion seed for the open composer: only for a RIGHT-side selection
  // whose every line resolves to current head text. null hides the button.
  const composerSuggestionSeed = useMemo(() => {
    if (!selection || !range || selection.side !== "RIGHT") return null;
    const lines = rightLinesText(hunks, range.lo, range.hi);
    return lines ? suggestionFence(lines) : null;
  }, [selection, range, hunks]);

  // A seed for an existing RIGHT-side line/diff comment, from its anchored
  // range — null (hidden button) for non-RIGHT, file/file-view, outdated, or
  // unresolvable lines (collapsed gaps).
  const suggestionSeedFor = useCallback(
    (c: Comment): string | null => {
      if (c.side !== "RIGHT" || c.subject_type !== "line" || c.origin !== "diff") return null;
      if (c.anchored_head_sha && c.anchored_head_sha !== detail.review.head_sha) return null;
      const lines = rightLinesText(hunks, c.start_line ?? c.line, c.line);
      return lines ? suggestionFence(lines) : null;
    },
    [hunks, detail.review.head_sha],
  );

  const submitSelectionComment = async (text: string) => {
    if (!selection || !range) return;
    const header = metaByKey.get(selection.focusKey)?.hunk ?? "";
    // Store the surrounding hunk lines (not just the commented ones) so the
    // export diff block carries context. Fall back to the bare selected lines if
    // the focus hunk can't be located.
    const focusHunk = hunks.find((h) => h.content === header);
    const diffHunk = focusHunk
      ? hunkContextSnippet(focusHunk, selection.side, range.lo, range.hi)
      : [
          header,
          ...[...metaByKey.values()]
            .filter((m) => m.side === selection.side && m.line >= range.lo && m.line <= range.hi)
            .sort((a, b) => a.line - b.line)
            .map((m) => m.lineText),
        ].join("\n");
    onSaving();
    await api.addComment({
      reviewId: detail.review.id,
      filePath: path,
      side: selection.side,
      line: range.hi,
      startLine: range.lo === range.hi ? null : range.lo,
      diffHunk,
      body: text,
      anchoredHeadSha: detail.review.head_sha,
    });
    setSelection(null);
    onSaved();
    onCommentsChanged();
  };

  const sendSelectionToChat = (text: string) => {
    if (!onSendToChat || !selection || !range) return;
    const header = metaByKey.get(selection.focusKey)?.hunk ?? "";
    const focusHunk = hunks.find((h) => h.content === header);
    const diffHunk = focusHunk
      ? hunkContextSnippet(focusHunk, selection.side, range.lo, range.hi)
      : [
          header,
          ...[...metaByKey.values()]
            .filter((m) => m.side === selection.side && m.line >= range.lo && m.line <= range.hi)
            .sort((a, b) => a.line - b.line)
            .map((m) => m.lineText),
        ].join("\n");
    const lineLabel = range.lo === range.hi ? `line ${range.lo}` : `lines ${range.lo}–${range.hi}`;
    const msg = `Regarding \`${path}\` ${lineLabel} (${selection.side}):\n\`\`\`\n${diffHunk}\n\`\`\`\n\n${text}`;
    setSelection(null);
    onSendToChat(msg);
  };

  const submitFileComment = async (text: string) => {
    onSaving();
    await api.addFileComment({ reviewId: detail.review.id, filePath: path, body: text });
    setFileComposerOpen(false);
    onSaved();
    onCommentsChanged();
  };

  const widgets: Record<string, React.ReactNode> = {};
  const keys = new Set<string>(commentsByKey.keys());
  for (const key of threadsByKey.keys()) keys.add(key);
  if (selection) keys.add(selection.focusKey);
  for (const key of keys) {
    const composerOpen = !readOnly && selection?.focusKey === key;
    const rangeLabel =
      composerOpen && range && range.lo !== range.hi
        ? `Lines ${range.lo}–${range.hi} (${selection!.side})`
        : undefined;
    const keyThreads = threadsByKey.get(key) ?? [];
    widgets[key] = (
      <>
        <LineWidget
          threads={commentsByKey.get(key) ?? []}
          headSha={detail.review.head_sha}
          baseSha={detail.review.base_sha}
          composerOpen={!!composerOpen}
          rangeLabel={rangeLabel}
          composerSuggestionSeed={composerOpen ? composerSuggestionSeed : null}
          suggestionSeedFor={suggestionSeedFor}
          readOnly={readOnly}
          canReply={!readOnly}
          onCloseComposer={() => setSelection(null)}
          onAdd={submitSelectionComment}
          onSendToChat={onSendToChat ? sendSelectionToChat : undefined}
          onThreadToChat={onDraftToChat}
          onSaving={onSaving}
          onSaved={onSaved}
          onCommentsChanged={onCommentsChanged}
        />
        {keyThreads.map((t) => (
          <GithubThread
            key={t.id}
            thread={t}
            ctx={threadCtx}
            reviewId={reviewId}
            draftReplies={draftRepliesByRoot.get(t.comments[0]?.databaseId ?? -1)}
            readOnly={readOnly}
            onCommentsChanged={onCommentsChanged}
            onSendToChat={onDraftToChat}
          />
        ))}
      </>
    );
  }

  const { add, del } = useMemo(() => countChanges(file), [file]);

  // Resolution progress for this file: count roots (file-view roots belong to the
  // file even though they render in the pane) and how many are resolved.
  const { rootCount, resolvedCount } = useMemo(() => {
    const roots = detail.comments.filter(
      (c) => c.file_path === path && c.parent_id == null && !isDraftReply(c),
    );
    return {
      rootCount: roots.length,
      resolvedCount: roots.filter((c) => c.resolved_at != null).length,
    };
  }, [detail.comments, path]);

  return (
    <div className="diff-file" id={`file-${index}`} data-file-path={path} ref={rootRef}>
      <div className="diff-file-header">
        <span className="file-path-group">
          <span className="file-path" title={path} data-cr-title-when="clipped">{path}</span>
          <button
            className="btn-icon copy-path-btn"
            title="Copy relative file path"
            onClick={(e) => {
              e.stopPropagation();
              navigator.clipboard.writeText(path);
              toast.info("Path copied to clipboard");
            }}
          >
            <Icon name="copy" size={12} />
          </button>
        </span>
        <span className="diff-stats">
          <span className="delta-add">+{add}</span>
          <span className="delta-del">−{del}</span>
          {rootCount > 0 && (
            <span className="comment-count muted">
              · {rootCount} comments
              {resolvedCount > 0 ? `, ${resolvedCount} resolved` : ""}
            </span>
          )}
          {!readOnly && (
            <button
              className="btn btn-sm btn-ghost file-comment-btn"
              title="Add a comment on the whole file"
              onClick={() => setFileComposerOpen(true)}
            >
              <Icon name="comment" size={12} /> Comment on file
            </button>
          )}
          <ViewFileButton
            viewTitle={
              isDeleted
                ? "File was deleted; no head version to view"
                : isRaster
                  ? "Open in the image diffs panel"
                  : file.isBinary
                    ? "Binary file; nothing to view"
                    : tooLarge
                      ? "File too large to view here; open it in VSCode"
                      : "View the full file and comment on any line"
            }
            viewDisabled={isDeleted || (isRaster ? imageDiffStatus.isLoading : file.isBinary || tooLarge)}
            onViewFile={() =>
              isRaster ? openImageDiffs(reviewId, imageDiffStatus.data?.state, path) : onOpenFilePane(path)
            }
            historyDisabledReason={blameRepo ? null : NO_CLONE}
            onHistory={() => onOpenHistory(isDeleted ? file.oldPath : file.newPath)}
          />
          <button
            className="btn btn-sm btn-ghost open-file-btn"
            title={
              isDeleted
                ? "File was deleted; no working copy to open"
                : "Open in VSCode (chat worktree)"
            }
            disabled={isDeleted || openingInVscode}
            onClick={openInChatWorktree}
          >
            <Icon name="ext" size={12} /> Open
          </button>
          {focus && !focus.fullyHidden && (
            <button
              className="btn btn-sm btn-ghost"
              title="Hide this file's hunks (focus override)"
              onClick={() => {
                const all = focus.whole ? [focus.whole] : focus.hunks;
                const overridden = all
                  .map((h) => h.entry)
                  .filter((e) => e?.override != null)
                  .map((e) => e!.hunk_id);
                if (overridden.length) focusActions.setHunkOverride(overridden, null);
                focusActions.setFileOverride(path, "hide");
              }}
            >
              <Icon name="eye" size={12} /> Hide file
            </button>
          )}
          <label className="viewed-toggle check" title="Collapse this file">
            <input
              type="checkbox"
              checked={viewed}
              onChange={(e) => setViewed.mutate(e.target.checked)}
            />
            Viewed
          </label>
        </span>
      </div>
      {(fileComments.length > 0 || fileComposerOpen) && (
        <div className="file-comments">
          {fileComments.map((t) => (
            <ThreadItem
              key={t.root.id}
              thread={t}
              headSha={detail.review.head_sha}
              baseSha={detail.review.base_sha}
              readOnly={readOnly}
              canReply={false}
              onThreadToChat={onDraftToChat}
              onSaving={onSaving}
              onSaved={onSaved}
              onCommentsChanged={onCommentsChanged}
            />
          ))}
          {fileComposerOpen && !readOnly && (
            <Composer
              onSubmit={submitFileComment}
              onCancel={() => setFileComposerOpen(false)}
              rangeLabel={`Whole file · ${path}`}
            />
          )}
        </div>
      )}
      {viewed ? null : tooLarge ? (
        <p className="muted binary-note">
          {overLimit ? (
            <>
              Diff too large to display ({(add + del).toLocaleString()} changed lines, limit{" "}
              {largeDiffMaxLines.toLocaleString()}).{" "}
            </>
          ) : (
            <>
              SVG source diff collapsed ({(add + del).toLocaleString()} changed lines).{" "}
              <button className="btn btn-sm btn-ghost" onClick={() => setShowSvgAnyway(true)}>
                Show anyway
              </button>{" "}
              <ImageDiffLink reviewId={reviewId} path={path} />{" "}
            </>
          )}
          {!isDeleted && (
            <button
              className="btn btn-sm btn-ghost"
              disabled={openingInVscode}
              onClick={openInChatWorktree}
            >
              <Icon name="ext" size={12} /> Open in VSCode
            </button>
          )}
        </p>
      ) : (
        <FileBody
          file={file}
          hunks={hunks}
          viewType={viewType}
          tokens={tokens}
          widgets={widgets}
          selectedChanges={selectedChanges}
          orphans={orphans}
          orphanThreads={orphanThreads}
          threadCtx={threadCtx}
          reviewId={reviewId}
          draftRepliesByRoot={draftRepliesByRoot}
          headSha={detail.review.head_sha}
          baseSha={detail.review.base_sha}
          readOnly={readOnly}
          canExpand={canExpand}
          focus={focus}
          focusActions={focusActions}
          onReveal={onReveal}
          onUnreveal={onUnreveal}
          expanding={expanding}
          expandError={expandError}
          oldLineCount={oldLineCount}
          generateLineClassName={generateLineClassName}
          onExpandBetween={expandBetween}
          onExpandLeading={expandLeading}
          onExpandTrailing={expandTrailing}
          onLineClick={onLineClick}
          blame={blame && blameRepo != null && !tooLarge}
          blameRepo={blameRepo}
          onOpenCommit={onOpenCommit}
          onSaving={onSaving}
          onSaved={onSaved}
          onCommentsChanged={onCommentsChanged}
          onDraftToChat={onDraftToChat}
        />
      )}
    </div>
  );
});

function FileBody({
  file,
  hunks,
  viewType,
  tokens,
  widgets,
  selectedChanges,
  orphans,
  orphanThreads,
  threadCtx,
  reviewId,
  draftRepliesByRoot,
  headSha,
  baseSha,
  readOnly,
  canExpand,
  focus,
  focusActions,
  onReveal,
  onUnreveal,
  expanding,
  expandError,
  oldLineCount,
  generateLineClassName,
  onExpandBetween,
  onExpandLeading,
  onExpandTrailing,
  onLineClick,
  blame,
  blameRepo,
  onOpenCommit,
  onSaving,
  onSaved,
  onCommentsChanged,
  onDraftToChat,
}: {
  file: FileData;
  hunks: HunkData[];
  viewType: ViewType;
  tokens: ReturnType<typeof tokenizeFile>;
  widgets: Record<string, React.ReactNode>;
  selectedChanges: string[];
  orphans: CommentThread[];
  orphanThreads: PrThread[];
  threadCtx: PrThreadCtx | null;
  reviewId: number;
  draftRepliesByRoot: Map<number, Comment[]>;
  headSha: string | null;
  baseSha: string | null;
  readOnly: boolean;
  canExpand: boolean;
  focus: FileFocus | null;
  focusActions: FocusActions;
  onReveal: (ids: string[]) => void;
  onUnreveal: (ids: string[]) => void;
  expanding: boolean;
  expandError: string | null;
  oldLineCount: number | null; // null until the base source is fetched
  generateLineClassName: (args: {
    changes: ChangeData[];
    defaultGenerate: () => string;
  }) => string | undefined;
  onExpandBetween: (prev: HunkData, next: HunkData, n: number) => void;
  onExpandLeading: (n: number) => void;
  onExpandTrailing: (n: number) => void;
  onLineClick: (args: { change: ChangeData | null }, event: React.MouseEvent) => void;
  blame: boolean;
  blameRepo: BlameRepo | null;
  onOpenCommit: OpenCommitFile;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
  onDraftToChat?: (text: string) => void;
}) {
  const hasDeletions = useMemo(
    () => file.hunks.some((h) => h.changes.some((c) => c.type === "delete")),
    [file.hunks],
  );
  const { renderGutter, error: blameError } = useBlameGutter({
    enabled: blame,
    repo: blameRepo ?? NO_BLAME_REPO,
    headSha,
    headPath: file.type === "delete" ? null : file.newPath,
    baseSha,
    basePath: file.type === "add" || !hasDeletions ? null : file.oldPath,
    onOpen: onOpenCommit,
  });
  return (
    <>
      {blame && blameError != null && (
        <p className="muted expand-error-note">Blame unavailable: {String(blameError)}</p>
      )}
      {expandError && (
        <p className="muted expand-error-note">
          Context expansion unavailable: {expandError}
        </p>
      )}
      {orphans.length > 0 && (
        <div className="orphan-comments">
          <p className="muted">
            Comments not matching the current diff (head may have changed):
          </p>
          {orphans.map((t) => (
            <ThreadItem
              key={t.root.id}
              thread={t}
              headSha={headSha}
              baseSha={baseSha}
              readOnly={readOnly}
              canReply={false}
              onThreadToChat={onDraftToChat}
              onSaving={onSaving}
              onSaved={onSaved}
              onCommentsChanged={onCommentsChanged}
            />
          ))}
        </div>
      )}
      {orphanThreads.length > 0 && (
        <div className="github-orphan-threads">
          <p className="muted">GitHub threads not on the current diff:</p>
          {orphanThreads.map((t) => (
            <GithubThread
              key={t.id}
              thread={t}
              ctx={threadCtx}
              reviewId={reviewId}
              draftReplies={draftRepliesByRoot.get(t.comments[0]?.databaseId ?? -1)}
              readOnly={readOnly}
              onCommentsChanged={onCommentsChanged}
              onSendToChat={onDraftToChat}
            />
          ))}
        </div>
      )}
      {file.isBinary || isRasterImagePath(fileDisplayPath(file)) ? (
        <p className="muted binary-note">
          Binary file not shown.{" "}
          {isImagePath(fileDisplayPath(file)) && <ImageDiffLink reviewId={reviewId} path={fileDisplayPath(file)} />}
        </p>
      ) : (
        <Diff
          className={blame ? "blame-on" : undefined}
          viewType={viewType}
          diffType={file.type}
          hunks={hunks}
          tokens={tokens}
          widgets={widgets}
          selectedChanges={selectedChanges}
          generateLineClassName={generateLineClassName}
          gutterEvents={{ onClick: onLineClick }}
          renderGutter={renderGutter}
        >
          {(renderedHunks) => {
            // Each rendered hunk maps back to the parsed hunks it covers (context
            // expansion merges neighbours). Hidden hunks stay in `hunks` so line
            // numbers and gap math are unchanged; they render as one bar per run.
            const focusOf = (h: HunkData): HunkFocus[] =>
              focus ? originalsIn(h, file.hunks).map((i) => focus.hunks[i]) : [];
            const isHidden = (h: HunkData | null) => {
              if (!h) return false;
              const fs = focusOf(h);
              return fs.length > 0 && fs.every((f) => f.hidden);
            };
            const rows: React.ReactElement[] = [];
            let run: HunkFocus[] = [];
            const flushRun = (key: string) => {
              if (run.length === 0) return;
              const ids = focusIds(run);
              rows.push(
                <Decoration key={`focus-bar-${key}`} className="focus-bar-row">
                  <FocusHiddenBar
                    hunks={run}
                    onReveal={() => onReveal(ids)}
                    onAlwaysShow={() => focusActions.setHunkOverride(ids, "show")}
                  />
                </Decoration>,
              );
              run = [];
            };
            renderedHunks.forEach((hunk, i) => {
              // All three gap kinds expand: leading (above the first hunk),
              // between hunks, and trailing (below the last hunk — its size is
              // unknown until the base source is fetched, so it renders
              // optimistically with no count). Gaps next to a hidden hunk don't.
              const prev = i === 0 ? null : renderedHunks[i - 1];
              const hidden = isHidden(hunk);
              if (hidden) {
                run.push(...focusOf(hunk));
                return;
              }
              flushRun(hunk.content);
              const collapsed = getCollapsedLinesCountBetween(prev, hunk);
              if (canExpand && prev == null && collapsed > 0) {
                rows.push(
                  <Decoration key="exp-top" className="diff-expander">
                    <ExpandControl
                      count={collapsed}
                      direction="up"
                      header={hunk.content}
                      busy={expanding}
                      onExpandChunk={() => onExpandLeading(EXPAND_CHUNK)}
                      onExpandAll={() => onExpandLeading(Number.POSITIVE_INFINITY)}
                    />
                  </Decoration>,
                );
              }
              if (canExpand && prev != null && !isHidden(prev) && collapsed > 0) {
                rows.push(
                  <Decoration key={`exp-${hunk.content}`} className="diff-expander">
                    <ExpandControl
                      count={collapsed}
                      header={hunk.content}
                      busy={expanding}
                      onExpandChunk={() => onExpandBetween(prev, hunk, EXPAND_CHUNK)}
                      onExpandAll={() => onExpandBetween(prev, hunk, collapsed)}
                    />
                  </Decoration>,
                );
              }
              const metas = focusOf(hunk).filter((f) => f.entry);
              if (metas.length > 0) {
                rows.push(
                  <Decoration key={`focus-meta-${hunk.content}`} className="focus-meta-row-wrap">
                    <>
                      {metas.map((f) => (
                        <FocusHunkMeta
                          key={f.entry!.hunk_id}
                          hunk={f}
                          onHide={() => {
                            onUnreveal([f.entry!.hunk_id]);
                            focusActions.setHunkOverride([f.entry!.hunk_id], "hide");
                          }}
                        />
                      ))}
                    </>
                  </Decoration>,
                );
              }
              rows.push(<Hunk key={hunk.content} hunk={hunk} />);
              if (
                canExpand &&
                i === renderedHunks.length - 1 &&
                (oldLineCount == null || trailingGap(hunk, oldLineCount) > 0)
              ) {
                rows.push(
                  <Decoration key="exp-bottom" className="diff-expander">
                    <ExpandControl
                      count={oldLineCount == null ? null : trailingGap(hunk, oldLineCount)}
                      direction="down"
                      busy={expanding}
                      onExpandChunk={() => onExpandTrailing(EXPAND_CHUNK)}
                      onExpandAll={() => onExpandTrailing(Number.POSITIVE_INFINITY)}
                    />
                  </Decoration>,
                );
              }
            });
            flushRun("end");
            return rows;
          }}
        </Diff>
      )}
    </>
  );
}

function focusIds(hunks: HunkFocus[]): string[] {
  return hunks.flatMap((h) => (h.entry ? [h.entry.hunk_id] : []));
}

function ExpandControl({
  count,
  busy,
  direction = "between",
  header,
  onExpandChunk,
  onExpandAll,
}: {
  /** null: size unknown (trailing gap before the base source is fetched). */
  count: number | null;
  busy: boolean;
  direction?: "up" | "down" | "between";
  /** The hunk header (`@@ -a,b +c,d @@ context`) of the hunk below, shown like GitHub does. */
  header?: string;
  onExpandChunk: () => void;
  onExpandAll: () => void;
}) {
  const arrow = direction === "up" ? "↑ " : direction === "down" ? "↓ " : "";
  return (
    <div className="expand-control">
      {busy ? (
        <span className="muted">Expanding…</span>
      ) : (
        <>
          <span className="expand-label">
            {count != null ? `⋯ ${count} hidden lines` : "⋯ hidden lines"}
          </span>
          {(count == null || count > EXPAND_CHUNK) && (
            <button className="expand-btn" onClick={onExpandChunk} disabled={busy}>
              {arrow}
              {EXPAND_CHUNK} lines
            </button>
          )}
          <button className="expand-btn" onClick={onExpandAll} disabled={busy}>
            all
          </button>
        </>
      )}
      {header && <span className="expand-header">{header}</span>}
    </div>
  );
}

export function LineWidget({
  threads,
  headSha,
  baseSha,
  composerOpen,
  rangeLabel,
  composerSuggestionSeed,
  suggestionSeedFor,
  readOnly,
  showOrigin,
  canReply = true,
  onCloseComposer,
  onAdd,
  onSendToChat,
  onThreadToChat,
  onSaving,
  onSaved,
  onCommentsChanged,
}: {
  threads: CommentThread[];
  headSha: string | null;
  baseSha: string | null;
  composerOpen: boolean;
  rangeLabel?: string;
  composerSuggestionSeed?: string | null;
  suggestionSeedFor?: (c: Comment) => string | null;
  readOnly: boolean;
  showOrigin?: boolean;
  canReply?: boolean;
  onCloseComposer: () => void;
  onAdd: (text: string) => Promise<void>;
  onSendToChat?: (text: string) => void;
  /** Prefill the chat with a whole thread ("Send to chat" on a comment). */
  onThreadToChat?: (text: string) => void;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
}) {
  if (threads.length === 0 && !composerOpen) return null;

  return (
    <div className="line-widget">
      {threads.map((t) => (
        <ThreadItem
          key={t.root.id}
          thread={t}
          headSha={headSha}
          baseSha={baseSha}
          readOnly={readOnly}
          showOrigin={showOrigin}
          canReply={canReply && !readOnly}
          suggestionSeedFor={suggestionSeedFor}
          onThreadToChat={onThreadToChat}
          onSaving={onSaving}
          onSaved={onSaved}
          onCommentsChanged={onCommentsChanged}
        />
      ))}
      {composerOpen && !readOnly && (
        <Composer
          onSubmit={onAdd}
          onCancel={onCloseComposer}
          rangeLabel={rangeLabel}
          suggestionSeed={composerSuggestionSeed}
          onSendToChat={onSendToChat}
        />
      )}
    </div>
  );
}

/**
 * A root comment plus its (one level of) replies, indented, with a Reply
 * affordance on anchored threads. Replies inherit the root's anchor server-side,
 * so the composer only needs the root id.
 */
export function ThreadItem({
  thread,
  headSha,
  baseSha,
  readOnly,
  showOrigin,
  canReply,
  suggestionSeedFor,
  onThreadToChat,
  onSaving,
  onSaved,
  onCommentsChanged,
}: {
  thread: CommentThread;
  headSha: string | null;
  baseSha: string | null;
  readOnly: boolean;
  showOrigin?: boolean;
  canReply?: boolean;
  suggestionSeedFor?: (c: Comment) => string | null;
  onThreadToChat?: (text: string) => void;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
}) {
  const [replyOpen, setReplyOpen] = useState(false);
  const { root, replies } = thread;
  const locked = readOnly || root.publication_id != null;

  // Resolved threads default to a collapsed one-line bar; re-derive when the
  // resolved state flips so resolving collapses and unresolving expands.
  const isResolved = root.resolved_at != null;
  const [expanded, setExpanded] = useState(() => !isResolved);
  const prevResolved = useRef(isResolved);
  useEffect(() => {
    if (prevResolved.current !== isResolved) {
      setExpanded(!isResolved);
      prevResolved.current = isResolved;
    }
  }, [isResolved]);

  const submitReply = async (text: string) => {
    onSaving();
    await api.addReply({ reviewId: root.review_id, parentId: root.id, body: text });
    setReplyOpen(false);
    onSaved();
    onCommentsChanged();
  };

  if (isResolved && !expanded) {
    return (
      <button className="resolved-bar" data-comment-id={root.id} onClick={() => setExpanded(true)}>
        <span className="resolved-bar-text">
          ✓ Resolved — {summaryLine(root.body)}
        </span>
        <span className="resolved-bar-caret">▸</span>
      </button>
    );
  }

  return (
    <div className="comment-thread" data-comment-id={root.id}>
      {isResolved && (
        <button
          className="resolved-collapse"
          title="Collapse resolved thread"
          onClick={() => setExpanded(false)}
        >
          ▾ Hide resolved thread
        </button>
      )}
      <CommentItem
        comment={root}
        headSha={headSha}
        baseSha={baseSha}
        readOnly={locked}
        showOrigin={showOrigin}
        replyCount={replies.length}
        suggestionSeed={suggestionSeedFor?.(root) ?? null}
        onSaving={onSaving}
        onSaved={onSaved}
        onCommentsChanged={onCommentsChanged}
      />
      {replies.length > 0 && (
        <div className="comment-replies">
          {replies.map((r) => (
            <CommentItem
              key={r.id}
              comment={r}
              headSha={headSha}
              baseSha={baseSha}
              readOnly={locked}
              showOrigin={showOrigin}
              onSaving={onSaving}
              onSaved={onSaved}
              onCommentsChanged={onCommentsChanged}
            />
          ))}
        </div>
      )}
      {replyOpen && !locked ? (
        <Composer
          onSubmit={submitReply}
          onCancel={() => setReplyOpen(false)}
          submitLabel="Reply"
        />
      ) : (
        <ThreadActions
          root={root}
          readOnly={locked}
          onReply={canReply && !locked ? () => setReplyOpen(true) : undefined}
          onSendToChat={
            onThreadToChat
              ? () => onThreadToChat(formatCommentThreadForChat(root, replies))
              : undefined
          }
          onCommentsChanged={onCommentsChanged}
        />
      )}
    </div>
  );
}

/** Root-comment-only tag pill: none/ai/local. Tagged comments publish only when an AI one is included. */
function CommentTagPill({ comment, readOnly }: { comment: Comment; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (readOnly) {
    if (!comment.tag) return null;
    return (
      <span
        className={isAiTag(comment.tag) ? "ai-pill" : "local-pill"}
        title={tagTitle(comment.tag)}
      >
        {tagLabel(comment.tag)}
      </span>
    );
  }

  const setTag = (tag: CommentTag | null) => {
    setOpen(false);
    const key = ["review", comment.review_id];
    queryClient.setQueriesData<ReviewDetail>({ queryKey: key }, (old) =>
      old
        ? { ...old, comments: old.comments.map((c) => (c.id === comment.id ? { ...c, tag } : c)) }
        : old,
    );
    api.setCommentTag(comment.id, tag).catch((e) => {
      toast.error(String(e));
      queryClient.invalidateQueries({ queryKey: key });
    });
  };

  return (
    <span className="comment-tag-menu" ref={ref}>
      <button
        type="button"
        className={
          isAiTag(comment.tag) ? "ai-pill" : comment.tag === "local" ? "local-pill" : "expand-btn"
        }
        title={comment.tag ? tagTitle(comment.tag) : "Tag the comment (AI or local)"}
        onClick={() => setOpen((o) => !o)}
      >
        {comment.tag ? tagLabel(comment.tag) : "+ tag"}
      </button>
      {open && (
        <span className="comment-tag-pop" role="menu">
          {([null, "ai", ...AI_SUBTAGS, "local"] as (CommentTag | null)[]).map((t) => (
            <button
              key={t ?? "none"}
              type="button"
              className={comment.tag === t ? "active" : ""}
              onClick={() => setTag(t)}
            >
              {t ? tagLabel(t) : "None"}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Root comments: paper plane right after the tag. Accent colour = goes into the GitHub review, grey =
 *  stays local; click to switch. Untagged comments default to published, AI ones to local, and
 *  `local`-tagged ones can't be published (disabled). */
function PublishToggle({ comment, readOnly }: { comment: Comment; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const on = willPublish(comment);
  const locked = comment.tag === "local";
  const title = locked
    ? "Local comment: never published to GitHub"
    : on
      ? "Published with the GitHub review. Click to keep it local"
      : "Kept local, not published. Click to publish it with the review";
  const toggle = () => {
    const key = ["review", comment.review_id];
    queryClient.setQueriesData<ReviewDetail>({ queryKey: key }, (old) =>
      old
        ? {
            ...old,
            comments: old.comments.map((c) => (c.id === comment.id ? { ...c, publish: !on } : c)),
          }
        : old,
    );
    api.setCommentPublish(comment.id, !on).catch((e) => {
      toast.error(String(e));
      queryClient.invalidateQueries({ queryKey: key });
    });
  };
  return (
    <button
      type="button"
      className={`publish-toggle${on ? " on" : ""}`}
      title={title}
      aria-label={title}
      aria-pressed={on}
      disabled={readOnly || locked}
      onClick={toggle}
    >
      <Icon name="send" size={13} />
    </button>
  );
}

export function CommentItem({
  comment,
  headSha,
  baseSha,
  readOnly,
  showOrigin,
  replyCount,
  suggestionSeed,
  onSaving,
  onSaved,
  onCommentsChanged,
}: {
  comment: Comment;
  headSha: string | null;
  baseSha: string | null;
  readOnly: boolean;
  showOrigin?: boolean;
  replyCount?: number;
  suggestionSeed?: string | null;
  onSaving: () => void;
  onSaved: () => void;
  onCommentsChanged: () => void;
}) {
  const [body, setBody] = useState(comment.body);
  const [tab, setTab] = useState<"write" | "preview">("preview");
  const save = useDebouncedCallback((text: string) => {
    onSaving();
    api
      .updateComment(comment.id, text)
      .then(onSaved)
      .catch((e) => toast.error(String(e)));
  }, 400);

  // The comment was anchored to a SHA its side has since moved past (LEFT → base,
  // RIGHT → head), so its line may no longer point at the code it was written
  // against. Flag it rather than silently mislanding it; Re-anchor clears it.
  const outdated = isCommentOutdated(comment, baseSha, headSha);
  const pin = anchorPin(comment);

  const isRoot = comment.parent_id == null;

  return (
    <div className="comment-item">
      <div className="comment-header">
        {isRoot && <CommentTagPill comment={comment} readOnly={readOnly} />}
        {isRoot && <PublishToggle comment={comment} readOnly={readOnly} />}
        {showOrigin && comment.origin === "file_view" && (
          <span
            className="origin-badge"
            title="Authored in the full-file view — folds into the review summary on publish, not posted as an inline GitHub comment."
          >
            in summary
          </span>
        )}
        {outdated && pin && (
          <span
            className="stale-badge"
            title={`Anchored to ${pin.slice(0, 7)}, but the ${
              comment.side === "LEFT" ? "base" : "head"
            } has since moved — this comment may no longer line up with the code.`}
          >
            outdated · {pin.slice(0, 7)}
          </span>
        )}
        {!readOnly && (
          <div className="comment-edit-tabs">
            <button
              className={tab === "write" ? "active" : ""}
              onClick={() => setTab("write")}
            >
              Write
            </button>
            <button
              className={tab === "preview" ? "active" : ""}
              onClick={() => setTab("preview")}
            >
              Preview
            </button>
          </div>
        )}
        {!readOnly && (
          <span className="comment-header-actions">
            {isRoot && (
              <button
                className="github-thread-action"
                onClick={async () => {
                  try {
                    await api.setCommentResolved(comment.id, !comment.resolved_at);
                    onCommentsChanged();
                  } catch (e) {
                    toast.error(String(e));
                  }
                }}
              >
                {comment.resolved_at ? "Unresolve" : "Resolve"}
              </button>
            )}
            <button
              className="btn-icon"
              title="Delete comment"
              onClick={async () => {
                const message =
                  replyCount && replyCount > 0
                    ? `Delete this comment and its ${replyCount} ${
                        replyCount === 1 ? "reply" : "replies"
                      }?`
                    : "Delete this comment?";
                if (
                  await confirmDialog({
                    title: "Delete comment",
                    message,
                    confirmLabel: "Delete",
                    danger: true,
                  })
                ) {
                  await api.deleteComment(comment.id);
                  onCommentsChanged();
                }
              }}
            >
              <Icon name="x" size={12} />
            </button>
          </span>
        )}
      </div>
      {readOnly ? (
        <Markdown source={comment.body} />
      ) : (
        <div className="comment-edit">
          {tab === "write" ? (
            <>
              {suggestionSeed != null && (
                <button
                  className="suggest-btn"
                  title="Insert a suggestion block prefilled with the current line(s)"
                  onClick={() => {
                    const next =
                      body.trim() === "" ? suggestionSeed : `${body}\n\n${suggestionSeed}`;
                    setBody(next);
                    save(next);
                  }}
                >
                  ± Insert suggestion
                </button>
              )}
              <textarea
                value={body}
                // Fit the text (8 to 30 rows); the corner handle still resizes.
                rows={Math.min(30, Math.max(8, body.split("\n").length + 1))}
                onChange={(e) => {
                  setBody(e.target.value);
                  save(e.target.value);
                }}
              />
            </>
          ) : (
            <Markdown source={body} />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The bottom action row of a local thread, styled like a GitHub thread's: Reply, Send to chat,
 * and for AI comments My voice (when the skill is installed).
 */
export function ThreadActions({
  root,
  readOnly,
  onReply,
  onSendToChat,
  onCommentsChanged,
}: {
  root: Comment;
  readOnly: boolean;
  onReply?: () => void;
  onSendToChat?: () => void;
  onCommentsChanged: () => void;
}) {
  const aiOff = useAiDisabledReason();
  const env = useQuery({ queryKey: ["environment"], queryFn: api.checkEnvironment, staleTime: Infinity });
  const ai = isAiTag(root.tag);

  const myVoice = useMutation({
    mutationFn: () => api.myVoiceRewrite(root.id),
    onSuccess: (r) => {
      onCommentsChanged();
      toast.success(
        r.changes
          ? `Draft added in your voice. Changes:\n${r.changes.slice(0, 600)}`
          : "Draft added in your voice",
      );
    },
    onError: (e) => toast.error(`My voice failed:\n${String(e)}`),
  });

  const canReply = !readOnly && onReply != null;
  const showMyVoice = ai && !readOnly && !!env.data?.my_voice_skill;
  if (!canReply && !onSendToChat && !showMyVoice) return null;

  return (
    <div className="github-thread-reply comment-thread-actions">
      {canReply && (
        <button className="github-thread-action" onClick={onReply}>
          Reply…
        </button>
      )}
      {onSendToChat && (
        <button
          className="github-thread-action"
          disabled={aiOff != null}
          title={aiOff ?? "Put this thread in the chat input"}
          onClick={onSendToChat}
        >
          Send to chat
        </button>
      )}
      {showMyVoice && (
        <button
          className="github-thread-action"
          disabled={aiOff != null || myVoice.isPending}
          title={
            aiOff ??
            "Rewrite with your my-voice skill into a new draft at this line (this AI comment stays)"
          }
          onClick={() => myVoice.mutate()}
        >
          {myVoice.isPending ? "Rewriting…" : "My voice"}
        </button>
      )}
    </div>
  );
}

export function Composer({
  onSubmit,
  onCancel,
  rangeLabel,
  submitLabel = "Add comment",
  secondaryLabel,
  onSecondarySubmit,
  suggestionSeed,
  onSendToChat,
}: {
  onSubmit: (text: string) => Promise<void>;
  onCancel: () => void;
  rangeLabel?: string;
  submitLabel?: string;
  secondaryLabel?: string;
  onSecondarySubmit?: (text: string) => Promise<void>;
  suggestionSeed?: string | null;
  onSendToChat?: (text: string) => void;
}) {
  const aiOff = useAiDisabledReason();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: (text: string) => Promise<void>) => {
    if (busy || text.trim() === "") return;
    setBusy(true);
    try {
      await fn(text.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="composer">
      {rangeLabel && <div className="composer-range">{rangeLabel}</div>}
      <textarea
        autoFocus
        placeholder="Leave a comment…"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && (e.metaKey || e.altKey)) {
            e.preventDefault();
            run(onSubmit);
          }
        }}
      />
      <div className="composer-actions">
        {suggestionSeed != null && (
          <button
            className="suggest-btn"
            title="Insert a suggestion block prefilled with the current line(s)"
            onClick={() =>
              setText((t) =>
                t.trim() === "" ? suggestionSeed : `${t}\n\n${suggestionSeed}`,
              )
            }
          >
            ± Insert suggestion
          </button>
        )}
        {onSendToChat && (
          <button
            className="btn btn-ghost"
            disabled={busy || text.trim() === "" || aiOff != null}
            title={aiOff ?? "Send to Chat panel instead of creating a comment"}
            onClick={() => {
              if (text.trim()) {
                onSendToChat(text.trim());
                onCancel();
              }
            }}
          >
            Send to Chat
          </button>
        )}
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        {onSecondarySubmit && (
          <button
            className="btn"
            disabled={busy || text.trim() === ""}
            onClick={() => run(onSecondarySubmit)}
          >
            {secondaryLabel}
          </button>
        )}
        <button
          className="btn btn-primary"
          disabled={busy || text.trim() === ""}
          onClick={() => run(onSubmit)}
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}

function safeFileName(title: string): string {
  return title.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "review";
}

function ExportModal({
  reviewId,
  title,
  repoPath,
  onClose,
  onExported,
}: {
  reviewId: number;
  title: string;
  repoPath: string | null;
  onClose: () => void;
  onExported: () => void;
}) {
  const [vscodeExporting, setVscodeExporting] = useState(false);
  const isLocal = repoPath != null;

  const previewQuery = useQuery({
    queryKey: ["preview", reviewId, "markdown"],
    queryFn: () => api.previewReview(reviewId, "markdown"),
  });

  const doExport = async (format: "markdown" | "json") => {
    const ext = format === "markdown" ? "md" : "json";
    const path = await pickSavePath(`${safeFileName(title)}.${ext}`, ext);
    if (!path) return;
    try {
      await api.exportReview(reviewId, path, format);
      onExported();
      await navigator.clipboard.writeText(path);
      toast.info(`Exported to ${path} (path copied)`);
      onClose();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const copyToClipboard = async (format: "markdown" | "json") => {
    try {
      const content = await api.previewReview(reviewId, format);
      await navigator.clipboard.writeText(content);
      toast.info(`${format === "markdown" ? "Markdown" : "JSON"} copied to clipboard`);
    } catch (e) {
      toast.error(String(e));
    }
  };

  const doVscodeExport = async () => {
    setVscodeExporting(true);
    try {
      const path = await api.exportVscodeReview(reviewId);
      onExported();
      await navigator.clipboard.writeText(path);
      toast.info(`Exported to VSCode: ${path} (path copied)`);
      onClose();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setVscodeExporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Export review</h3>
          <button className="btn-icon" onClick={onClose}>
            ✕
          </button>
        </div>
        <p className="muted">Markdown preview (AI-readable). Export is repeatable.</p>
        <pre className="export-preview">
          {previewQuery.isLoading ? "Loading…" : previewQuery.data}
        </pre>
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          {isLocal && (
            <button onClick={doVscodeExport} disabled={vscodeExporting}>
              {vscodeExporting ? "Exporting…" : "Export to VSCode"}
            </button>
          )}
          <button onClick={() => copyToClipboard("json")}>Copy JSON</button>
          <button onClick={() => copyToClipboard("markdown")}>Copy Markdown</button>
          <button onClick={() => doExport("json")}>Save JSON</button>
          <button className="btn-primary" onClick={() => doExport("markdown")}>
            Save Markdown
          </button>
        </div>
      </div>
    </div>
  );
}
