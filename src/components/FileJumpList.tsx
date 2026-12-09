import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { parseDiff } from "react-diff-view";
import { api } from "../lib/api";
import { reviewDiffQuery } from "../lib/reviewQueries";
import { countChanges, fileDisplayPath } from "../lib/diff";
import {
  FILE_CATEGORIES,
  categorize,
  compileCategoryRules,
  type FileCategory,
} from "../lib/fileCategory";
import { useSettingsStore } from "../lib/settings";
import { isDraftReply } from "../lib/threads";
import { summaryLine } from "../lib/text";
import { timeAgo } from "../lib/timeAgo";
import type { JumpListHandle } from "../lib/keyboard";
import type { PrThread } from "../lib/types";
import { AI_SUBTAGS, isAiTag, tagLabel, type CommentTag } from "../lib/commentTag";
import {
  DEFAULT_COMMENT_FILTER,
  isCommentFilterActive,
  isToPublish,
  matchesCommentFilter,
  type CommentFilter,
  type PublishFilter,
  type ResolutionFilter,
  type SourceFilter,
} from "../lib/commentFilter";
import { ContextPane } from "./ContextPane";
import { FileTree, useTreeCollapse, type FileRow } from "./FileTree";
import { Icon } from "./icons";

type SortMode = "file" | "time";

interface ReplyEntry {
  key: string;
  body: string;
  createdAt: string;
  source: "draft" | "published" | "github";
}

interface DisplayItem {
  key: string;
  filePath: string;
  line: number | null;
  startLine: number | null;
  isFileLevel: boolean;
  body: string;
  isResolved: boolean;
  createdAt: string;
  source: "draft" | "published" | "github";
  /** `ai`/`local`/none, for local comments only (GitHub threads are untagged). */
  tag: CommentTag | null;
  toPublish: boolean;
  scrollId: string;
  scrollAttr: "comment-id" | "thread-id";
  replies: ReplyEntry[];
}

export function FileJumpList({
  reviewId,
  scrollRootRef,
  controlRef,
  paneCollapsed,
  onToggle,
  maximized = false,
  onToggleMaximize,
  threads = [],
  hiddenPaths,
  typeFilter,
  onTypeFilterChange,
  commentFilter,
  onCommentFilterChange,
  prContext,
}: {
  reviewId: number;
  scrollRootRef: RefObject<HTMLElement | null>;
  controlRef?: MutableRefObject<JumpListHandle | null>;
  paneCollapsed?: boolean;
  onToggle?: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  threads?: PrThread[];
  /** Paths focus hides entirely; removed from the list like a type filter. */
  hiddenPaths?: Set<string>;
  typeFilter: "all" | FileCategory;
  onTypeFilterChange: (filter: "all" | FileCategory) => void;
  /** Comment filters; owned by the review so the diff applies them too. */
  commentFilter: CommentFilter;
  onCommentFilterChange: (filter: CommentFilter) => void;
  /** GitHub PR coordinates for the Context tab; null hides that tab (local reviews). */
  prContext?: { owner: string; name: string; number: number } | null;
}) {
  const detailQuery = useQuery({
    queryKey: ["review", reviewId],
    queryFn: () => api.getReview(reviewId),
    enabled: reviewId != null,
  });
  const detail = detailQuery.data;

  const diffQuery = useQuery(reviewDiffQuery(reviewId, detail));
  const diff = diffQuery.data;

  const files = useMemo(() => (diff ? parseDiff(diff) : []), [diff]);

  const countByPath = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of detail?.comments ?? []) {
      map.set(c.file_path, (map.get(c.file_path) ?? 0) + 1);
    }
    return map;
  }, [detail?.comments]);

  const viewedSet = useMemo(
    () => new Set(detail?.viewed_files ?? []),
    [detail?.viewed_files],
  );

  const fileTestPatterns = useSettingsStore((s) => s.fileTestPatterns);
  const fileConfigPatterns = useSettingsStore((s) => s.fileConfigPatterns);
  const categoryRules = useMemo(
    () => compileCategoryRules(fileTestPatterns, fileConfigPatterns),
    [fileTestPatterns, fileConfigPatterns],
  );

  const rows = useMemo(
    (): FileRow[] =>
      files.map((file, index) => {
        const path = fileDisplayPath(file);
        const { add, del } = countChanges(file);
        return {
          index,
          path,
          add,
          del,
          count: countByPath.get(path) ?? 0,
          viewed: viewedSet.has(path),
          category: categorize(path, categoryRules),
          status: file.type,
        };
      }),
    [files, countByPath, viewedSet, categoryRules],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<FileCategory, number> = { code: 0, tests: 0, config: 0 };
    for (const r of rows) counts[r.category]++;
    return counts;
  }, [rows]);
  const visibleRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          (typeFilter === "all" || r.category === typeFilter) && !hiddenPaths?.has(r.path),
      ),
    [rows, typeFilter, hiddenPaths],
  );

  const [activeIndex, setActiveIndex] = useState(0);
  // A click selects a file outright and "locks" auto-selection: the scrollspy is
  // muted while the click-triggered smooth scroll plays out, then released once
  // scrolling goes quiet — without re-picking — so the chosen file stays selected
  // until the user actually scrolls again. (Otherwise the smooth scroll, or the
  // bottom-of-view fallback, would immediately steal the selection back — which
  // is why a trailing file that already fits on screen couldn't stay selected.)
  const lockedRef = useRef(false);
  const releaseTimerRef = useRef(0);

  // Track the active file from scroll position, scoping every `#file-N` lookup
  // to this review's own scroll panel. Other mounted review tabs render the same
  // `file-N` ids, so a document-wide getElementById would resolve to whichever
  // tab is first in the DOM (often a display:none one) — which is why the jump
  // list reacted on one tab and went dead on the others. A scrollspy (rather than
  // an IntersectionObserver band) also lets the last file win: a short trailing
  // file can never scroll far enough up to trip an observer trigger zone.
  useEffect(() => {
    const root = scrollRootRef.current;
    if (!root || files.length === 0) return;

    let raf = 0;
    const recompute = () => {
      raf = 0;
      if (lockedRef.current) return;
      const trigger = root.getBoundingClientRect().top + 100;
      let active = 0;
      for (let i = 0; i < files.length; i++) {
        const el = root.querySelector<HTMLElement>(`#file-${i}`);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= trigger) active = i;
        else break;
      }
      // A short trailing file can't reach the trigger line; once the panel is
      // scrolled to the bottom, treat the last file as active.
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2) {
        active = files.length - 1;
      }
      setActiveIndex(active);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(recompute);
    };
    const onScroll = () => {
      // While a manual selection holds, don't auto-pick. Each scroll event from
      // the click's smooth scroll just pushes the release back; once scrolling
      // has been quiet briefly, hand control back to the scrollspy as-is.
      if (lockedRef.current) {
        window.clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = window.setTimeout(() => {
          lockedRef.current = false;
        }, 150);
        return;
      }
      schedule();
    };

    recompute();
    root.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(root);
    return () => {
      root.removeEventListener("scroll", onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(releaseTimerRef.current);
    };
  }, [files.length, reviewId, scrollRootRef]);

  const jumpTo = (index: number) => {
    lockedRef.current = true;
    // Fallback for clicking a file that's already in view: no scroll fires, so
    // the scroll-settle handler never runs — release the lock after a beat.
    window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      lockedRef.current = false;
    }, 700);
    setActiveIndex(index);
    scrollRootRef.current
      ?.querySelector(`#file-${index}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // Publish the live nav state so ReviewView's keyboard handler can drive
  // file-nav off the same scrollspy (`jumpTo` keeps its lock/release behaviour).
  // Dep-less so it republishes after every render (activeIndex changes as the
  // user scrolls); nulled on unmount.
  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = { activeIndex, fileCount: rows.length, jumpTo };
    return () => {
      controlRef.current = null;
    };
  });

  const { collapsed, toggleDir } = useTreeCollapse();

  // ── Comments tab ──────────────────────────────────────────────
  const leftPaneTab = useSettingsStore((s) => s.leftPaneTab);
  const setLeftPaneTab = useSettingsStore((s) => s.setLeftPaneTab);
  const [activeTab, setActiveTab] = useState<"files" | "comments" | "context">(
    leftPaneTab === "context" && prContext ? "context" : "files",
  );
  const resolutionFilter = commentFilter.resolution;
  const sourceFilter = commentFilter.source;
  const setResolutionFilter = (resolution: ResolutionFilter) =>
    onCommentFilterChange({ ...commentFilter, resolution });
  const setSourceFilter = (source: SourceFilter) => onCommentFilterChange({ ...commentFilter, source });
  const setPublishFilter = (publish: PublishFilter) =>
    onCommentFilterChange({ ...commentFilter, publish });
  const [sortMode, setSortMode] = useState<SortMode>("time");

  const allComments = detail?.comments ?? [];

  const displayItems = useMemo((): DisplayItem[] => {
    const items: DisplayItem[] = [];

    // Build reply map for local comments
    const repliesByParent = new Map<number, typeof allComments>();
    for (const c of allComments) {
      if (c.parent_id != null) {
        const arr = repliesByParent.get(c.parent_id) ?? [];
        arr.push(c);
        repliesByParent.set(c.parent_id, arr);
      }
    }

    // Local root comments
    for (const c of allComments) {
      if (c.parent_id != null || isDraftReply(c)) continue;
      const rawReplies = repliesByParent.get(c.id) ?? [];
      rawReplies.sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
      );
      items.push({
        key: `local:${c.id}`,
        filePath: c.file_path,
        line: c.line,
        startLine: c.start_line,
        isFileLevel: c.subject_type === "file",
        body: c.body,
        isResolved: c.resolved_at != null,
        createdAt: c.created_at,
        source: c.publication_id != null ? "published" : "draft",
        tag: c.tag,
        toPublish: isToPublish(c),
        scrollId: String(c.id),
        scrollAttr: "comment-id",
        replies: rawReplies.map((r) => ({
          key: `local-reply:${r.id}`,
          body: r.body,
          createdAt: r.created_at,
          source: r.publication_id != null ? ("published" as const) : ("draft" as const),
        })),
      });
    }

    // GitHub PR threads (first comment is the root)
    for (const t of threads) {
      if (!t.path || t.comments.length === 0) continue;
      const [root, ...rest] = t.comments;
      items.push({
        key: `github:${t.id}`,
        filePath: t.path,
        line: t.line,
        startLine: t.startLine,
        isFileLevel: t.subjectType === "FILE",
        body: root.body,
        isResolved: t.isResolved,
        createdAt: root.createdAt,
        source: "github",
        tag: null,
        toPublish: false,
        scrollId: t.id,
        scrollAttr: "thread-id",
        replies: rest.map((r) => ({
          key: `gh-reply:${r.id}`,
          body: r.body,
          createdAt: r.createdAt,
          source: "github" as const,
        })),
      });
    }

    return items;
  }, [allComments, threads]);

  const filteredItems = useMemo(() => {
    return displayItems.filter((item) => matchesCommentFilter(item, commentFilter));
  }, [displayItems, commentFilter]);

  const scrollToItem = (item: DisplayItem) => {
    const root = scrollRootRef.current;
    if (!root) return;
    const attr = item.scrollAttr === "comment-id" ? "data-comment-id" : "data-thread-id";
    const el = root.querySelector<HTMLElement>(`[${attr}="${item.scrollId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("kb-flash");
      setTimeout(() => el.classList.remove("kb-flash"), 900);
    } else {
      // Comment is inside a collapsed (viewed) file — scroll to its file header
      const fileIdx = rows.findIndex((r) => r.path === item.filePath);
      if (fileIdx >= 0) jumpTo(fileIdx);
    }
  };

  const renderThread = (item: DisplayItem) => {
    const loc = item.isFileLevel
      ? "File"
      : item.line == null
        ? "—"
        : item.startLine != null && item.startLine !== item.line
          ? `L${item.startLine}–${item.line}`
          : `L${item.line}`;
    return (
      <div key={item.key} className={`comment-list-thread${item.isResolved ? " resolved" : ""}`}>
        <button
          type="button"
          className="comment-list-row"
          onClick={() => scrollToItem(item)}
          title={`${item.filePath}${item.line != null ? `:${item.line}` : ""}`}
        >
          <span className="comment-list-loc">{loc}</span>
          <span className="comment-list-body">{summaryLine(item.body)}</span>
          <span className="comment-list-meta">
            {item.source === "github" && (
              <span className="comment-list-source-gh">GH</span>
            )}
            {item.tag && (
              <span className={isAiTag(item.tag) ? "ai-pill" : "local-pill"}>{tagLabel(item.tag)}</span>
            )}
            {item.isResolved && (
              <Icon name="check" size={11} className="comment-list-resolved-icon" />
            )}
            <span className="comment-list-time">{timeAgo(item.createdAt)}</span>
          </span>
        </button>
        {item.replies.map((r) => (
          <button
            key={r.key}
            type="button"
            className="comment-list-reply"
            onClick={() => scrollToItem(item)}
            title={r.body}
          >
            <span className="comment-list-reply-body">{summaryLine(r.body)}</span>
            {r.source === "github" && (
              <span className="comment-list-source-gh">GH</span>
            )}
            <span className="comment-list-time">{timeAgo(r.createdAt)}</span>
          </button>
        ))}
      </div>
    );
  };

  const renderCommentList = (): ReactNode => {
    if (filteredItems.length === 0) {
      return (
        <p className="comment-list-empty">
          {displayItems.length === 0 ? "No comments yet." : "No matching comments."}
        </p>
      );
    }

    if (sortMode === "time") {
      const effectiveTime = (item: DisplayItem) => {
        const last = item.replies[item.replies.length - 1];
        return new Date(last ? last.createdAt : item.createdAt).getTime();
      };
      const sorted = [...filteredItems].sort((a, b) => effectiveTime(b) - effectiveTime(a));
      return sorted.map(renderThread);
    }

    // Group by file, ordered by file index in the diff
    const pathOrder = new Map(rows.map((r) => [r.path, r.index]));
    const groups = new Map<string, DisplayItem[]>();
    for (const item of filteredItems) {
      const arr = groups.get(item.filePath) ?? [];
      arr.push(item);
      groups.set(item.filePath, arr);
    }
    const sortedPaths = [...groups.keys()].sort((a, b) => {
      const ai = pathOrder.get(a) ?? Infinity;
      const bi = pathOrder.get(b) ?? Infinity;
      return ai !== bi ? ai - bi : a.localeCompare(b);
    });

    return sortedPaths.map((path) => {
      const groupItems = (groups.get(path) ?? []).sort((a, b) => {
        if (a.isFileLevel && !b.isFileLevel) return -1;
        if (!a.isFileLevel && b.isFileLevel) return 1;
        return (a.line ?? 0) - (b.line ?? 0);
      });
      const fileName = path.split("/").pop() ?? path;
      return (
        <div key={path} className="comment-list-group">
          <div className="comment-list-file" title={path}>
            {fileName}
          </div>
          {groupItems.map(renderThread)}
        </div>
      );
    });
  };

  const hasGithubThreads = threads.length > 0;
  const hasAiComments = displayItems.some((i) => isAiTag(i.tag));
  const presentAiSubtags = AI_SUBTAGS.filter((t) => displayItems.some((i) => i.tag === t));
  const hasLocalComments = displayItems.some((i) => i.tag === "local");
  const hasTaggedComments = hasAiComments || hasLocalComments;
  const hasSentComments = displayItems.some((i) => i.source === "published");

  return (
    <nav className={`jump-list${paneCollapsed ? " jump-list--collapsed" : ""}`}>
      {paneCollapsed ? (
        <button
          className="btn btn-sm btn-ghost sidebar-toggle sidebar-expand-btn"
          title="Show file list (b)"
          onClick={onToggle}
        >
          <Icon name="menu" size={14} />
        </button>
      ) : (
        <>
          <div className="sidebar-tabs">
            <button
              type="button"
              className={`sidebar-tab${activeTab === "files" ? " active" : ""}`}
              onClick={() => {
                setActiveTab("files");
                setLeftPaneTab("files");
              }}
            >
              Files ({rows.length})
            </button>
            <button
              type="button"
              className={`sidebar-tab${activeTab === "comments" ? " active" : ""}`}
              onClick={() => setActiveTab("comments")}
            >
              Comments ({displayItems.length})
            </button>
            {prContext && (
              <button
                type="button"
                className={`sidebar-tab${activeTab === "context" ? " active" : ""}`}
                onClick={() => {
                  setActiveTab("context");
                  setLeftPaneTab("context");
                }}
              >
                Context
              </button>
            )}
            {onToggleMaximize && (
              <button
                className="btn btn-sm btn-ghost sidebar-toggle"
                title={maximized ? "Restore panel size" : "Maximize panel"}
                aria-label={maximized ? "Restore panel size" : "Maximize panel"}
                onClick={onToggleMaximize}
              >
                <Icon name={maximized ? "collapse" : "expand"} size={12} />
              </button>
            )}
            {onToggle && (
              <button
                className="btn btn-sm btn-ghost sidebar-toggle"
                title="Hide sidebar (b)"
                onClick={onToggle}
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </div>

          {activeTab === "context" ? (
            prContext && (
              <div className="jump-list-content">
                <ContextPane owner={prContext.owner} name={prContext.name} number={prContext.number} />
              </div>
            )
          ) : activeTab === "files" ? (
            <>
              <div className="comment-filters">
                <div className="comment-filter-group">
                  {[{ key: "all" as const, label: "All" }, ...FILE_CATEGORIES].map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      className={`comment-filter-btn${typeFilter === c.key ? " active" : ""}`}
                      onClick={() => onTypeFilterChange(c.key)}
                    >
                      {c.label} {c.key === "all" ? rows.length : categoryCounts[c.key]}
                    </button>
                  ))}
                </div>
                {!!hiddenPaths?.size && (
                  <p className="muted focus-hidden-count">
                    {hiddenPaths.size} {hiddenPaths.size === 1 ? "file" : "files"} hidden by focus
                  </p>
                )}
                {isCommentFilterActive(commentFilter) && (
                  <p className="muted focus-hidden-count">
                    Comments filtered in the diff ·{" "}
                    <button
                      type="button"
                      className="comment-filter-btn"
                      onClick={() => onCommentFilterChange(DEFAULT_COMMENT_FILTER)}
                    >
                      Reset
                    </button>
                  </p>
                )}
              </div>
              <div className="jump-list-content">
                {visibleRows.length === 0 && rows.length > 0 ? (
                  <p className="comment-list-empty">No matching files.</p>
                ) : (
                  <FileTree
                    rows={visibleRows}
                    activeIndex={activeIndex}
                    collapsed={collapsed}
                    onToggleDir={toggleDir}
                    onPick={jumpTo}
                  />
                )}
              </div>
            </>
          ) : (
            <>
              <div className="comment-filters">
                <div className="comment-filter-group">
                  {(["all", "unresolved", "resolved"] as ResolutionFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`comment-filter-btn${resolutionFilter === f ? " active" : ""}`}
                      onClick={() => setResolutionFilter(f)}
                    >
                      {f === "all" ? "All" : f === "unresolved" ? "Open" : "Resolved"}
                    </button>
                  ))}
                </div>
                {(hasGithubThreads || hasTaggedComments || hasSentComments) && (
                  <div className="comment-filter-group">
                    {(
                      [
                        "all",
                        "draft",
                        "published",
                        ...(hasGithubThreads ? (["github"] as const) : []),
                        ...(hasAiComments ? (["ai"] as const) : []),
                        ...presentAiSubtags,
                        ...(hasLocalComments ? (["local"] as const) : []),
                      ] as SourceFilter[]
                    ).map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={`comment-filter-btn${sourceFilter === s ? " active" : ""}`}
                        onClick={() => setSourceFilter(s)}
                      >
                        {s === "all"
                          ? "All"
                          : s === "draft"
                            ? "Draft"
                            : s === "published"
                              ? "Pub"
                              : s === "github"
                                ? "GH"
                                : tagLabel(s)}
                      </button>
                    ))}
                  </div>
                )}
                <div className="comment-filter-group">
                  {(["all", "publish"] as PublishFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`comment-filter-btn${commentFilter.publish === f ? " active" : ""}`}
                      title={
                        f === "publish"
                          ? "Only the comments the next publish sends (publish toggle on)"
                          : undefined
                      }
                      onClick={() => setPublishFilter(f)}
                    >
                      {f === "all"
                        ? "All"
                        : `To publish (${displayItems.filter((i) => i.toPublish).length})`}
                    </button>
                  ))}
                </div>
                <div className="comment-filter-group">
                  {(["file", "time"] as SortMode[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`comment-filter-btn${sortMode === s ? " active" : ""}`}
                      onClick={() => setSortMode(s)}
                    >
                      {s === "file" ? "By file" : "By time"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="jump-list-content">
                {renderCommentList()}
              </div>
            </>
          )}
        </>
      )}
    </nav>
  );
}
