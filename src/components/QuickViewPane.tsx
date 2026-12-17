import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { parseDiff } from "react-diff-view";
import { api } from "../lib/api";
import { countChanges, fileDisplayPath } from "../lib/diff";
import { categorize, compileCategoryRules } from "../lib/fileCategory";
import { isEditableTarget } from "../lib/keyboard";
import { currentShortcutBindings, useSettingsStore } from "../lib/settings";
import { actionFor } from "../lib/shortcuts";
import { trackPane, trackShortcut } from "../lib/activity";
import type { InboxItem } from "../lib/types";
import { DiffViewer } from "./DiffViewer";
import { FileJumpPicker } from "./FileJumpPicker";
import { FileTree, useTreeCollapse, type FileRow } from "./FileTree";
import { Icon } from "./icons";
import { PrMetaPanel } from "./PrMetaPanel";

/**
 * Right-hand slide-out previewing an Inbox PR's diff. Nothing is stored: the diff comes
 * straight from `gh pr diff` and the header actions are handled by the Inbox.
 * A transparent backdrop closes it on an outside click, like Esc and the close button.
 */
export function QuickViewPane({
  item,
  viewerLogin,
  onClose,
  onOpenReview,
  onApprove,
  onApproveAndMerge,
}: {
  item: InboxItem;
  viewerLogin: string | null;
  onClose: () => void;
  onOpenReview: () => void;
  onApprove: () => void;
  /** `autoMergeOn`: GitHub already has auto-merge on, so only the approval is needed. */
  onApproveAndMerge: (autoMergeOn: boolean) => void;
}) {
  const [owner, name] = item.repo.split("/");

  const diffQuery = useQuery({
    queryKey: ["quick-pr-diff", owner, name, item.number],
    queryFn: () => api.quickPrDiff(owner, name, item.number),
    staleTime: 60_000,
    retry: false,
  });
  // The mirror copy is instant; it drives the button guards and the details panel.
  const metaQuery = useQuery({
    queryKey: ["pr-meta-mirror", owner, name, item.number],
    queryFn: () => api.mirrorPrMeta(owner, name, item.number),
  });

  const meta = metaQuery.data;
  const own = viewerLogin != null && item.author_login === viewerLogin;
  const autoMergeOn = meta?.autoMerge != null;
  const mergeBlocked = !meta
    ? "Loading PR status…"
    : meta.state !== "OPEN"
      ? "PR is not open"
      : meta.isDraft && !autoMergeOn
        ? "Draft PRs can't be merged"
        : null;

  return (
    <QuickDiffPane
      title={
        <>
          <span className="mono">
            {item.repo}#{item.number}
          </span>{" "}
          {item.title}
        </>
      }
      titleText={item.title}
      diffText={diffQuery.data}
      isLoading={diffQuery.isLoading}
      error={diffQuery.isError ? diffQuery.error : null}
      errorHint="Use Open review for large PRs."
      onClose={onClose}
      details={<PrMetaPanel owner={owner} name={name} number={item.number} />}
      actions={
        <>
          <button className="btn btn-sm btn-primary" onClick={onOpenReview} title="Open (or resume) the review">
            Open review
          </button>
          {!own && (
            <>
              <button className="btn btn-sm" onClick={onApprove} title="Approve the PR">
                Approve
              </button>
              <button
                className="btn btn-sm"
                disabled={mergeBlocked != null}
                onClick={() => onApproveAndMerge(autoMergeOn)}
                title={mergeBlocked ?? "Approve the PR and enable auto-merge (squash)"}
              >
                🚀 Approve & merge
              </button>
            </>
          )}
        </>
      }
    />
  );
}

/** The slide-out shell shared by the Inbox quick view and the new-commits quick view:
 *  backdrop + Esc close, a header with caller-supplied actions, a jump-to-file bar and the diff. */
export function QuickDiffPane({
  title,
  titleText,
  actions,
  diffText,
  isLoading,
  error,
  errorHint,
  onClose,
  details,
}: {
  title: ReactNode;
  titleText?: string;
  actions: ReactNode;
  diffText: string | undefined;
  isLoading: boolean;
  error: unknown;
  errorHint?: string;
  onClose: () => void;
  details?: ReactNode;
}) {
  const viewType = useSettingsStore((s) => s.defaultViewType);
  const fileTestPatterns = useSettingsStore((s) => s.fileTestPatterns);
  const fileConfigPatterns = useSettingsStore((s) => s.fileConfigPatterns);
  const [expanded, setExpanded] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const hasDetails = details != null;
  const [activePath, setActivePath] = useState<string | null>(null);
  const { collapsed, toggleDir } = useTreeCollapse();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (!hasDetails || isEditableTarget(e.target)) return;
      if (actionFor(e, "review", currentShortcutBindings()) !== "togglePrDetails") return;
      if (
        e.target instanceof Element &&
        e.target.closest("button, a, summary, [role=button], [role=checkbox], [role=tab]")
      )
        return;
      e.preventDefault();
      trackShortcut("togglePrDetails");
      trackPane("quickDetails", !detailsOpen);
      setDetailsOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, hasDetails]);

  const files = useMemo(
    () =>
      diffText != null
        ? parseDiff(diffText).map((f) => ({
            path: fileDisplayPath(f),
            status: f.type,
            ...countChanges(f),
          }))
        : [],
    [diffText],
  );

  // The expanded view's tree: same rows as a normal review's Files tab (no comments or viewed marks).
  const rows = useMemo((): FileRow[] => {
    const rules = compileCategoryRules(fileTestPatterns, fileConfigPatterns);
    return files.map((f, index) => ({
      index,
      path: f.path,
      add: f.add,
      del: f.del,
      count: 0,
      viewed: false,
      category: categorize(f.path, rules),
      status: f.status,
    }));
  }, [files, fileTestPatterns, fileConfigPatterns]);
  const diffView = useMemo(
    () => (diffText != null ? <DiffViewer diffText={diffText} viewType={viewType} /> : null),
    [diffText, viewType],
  );
  const activeIndex = Math.max(0, files.findIndex((f) => f.path === activePath));

  const jumpTo = (path: string) => {
    setActivePath(path);
    for (const el of document.querySelectorAll<HTMLElement>(".quick-view-body [data-file-path]")) {
      if (el.dataset.filePath === path) {
        el.scrollIntoView({ block: "start" });
        return;
      }
    }
  };

  return (
    <>
      <div className="quick-view-backdrop" onClick={onClose} />
      <aside className={`file-view-pane${expanded ? " quick-view-expanded" : ""}`} aria-label="Quick view">
        <div className="file-view-pane-header">
          <button
            className="btn-icon"
            title={expanded ? "Collapse to side pane" : "Expand to full view"}
            aria-pressed={expanded}
            onClick={() => setExpanded((e) => !e)}
          >
            <Icon name={expanded ? "collapse" : "expand"} size={14} />
          </button>
          {hasDetails && (
            <button
              className={`btn-icon quick-view-details-toggle${detailsOpen ? "" : " collapsed"}`}
              title={detailsOpen ? "Hide PR details (Space)" : "Show PR details (Space)"}
              aria-label={detailsOpen ? "Hide PR details" : "Show PR details"}
              aria-expanded={detailsOpen}
              onClick={() => {
                trackPane("quickDetails", !detailsOpen);
                setDetailsOpen((o) => !o);
              }}
            >
              <Icon name="chev" size={14} className="quick-view-details-chev" />
            </button>
          )}
          <span className="file-path" title={titleText}>
            {title}
          </span>
          {actions}
          <button className="btn-icon" title="Close (Esc)" onClick={onClose}>
            ✕
          </button>
        </div>
        {hasDetails && (
          <div className="quick-view-details" hidden={!detailsOpen}>
            {details}
          </div>
        )}
        <div className="quick-view-split">
        {expanded && files.length > 0 && (
          <nav className="jump-list quick-view-tree" aria-label="Files">
            <div className="jump-list-content">
              <FileTree
                rows={rows}
                activeIndex={activeIndex}
                collapsed={collapsed}
                onToggleDir={toggleDir}
                onPick={(i) => jumpTo(files[i].path)}
              />
            </div>
          </nav>
        )}
        <div className={`file-view-pane-body quick-view-body${files.length > 1 ? " has-filebar" : ""}`}>
          {isLoading && <p className="muted quick-view-note">Loading diff…</p>}
          {error != null && (
            <p className="muted quick-view-note">
              Could not load the diff ({String(error)}).{errorHint ? ` ${errorHint}` : ""}
            </p>
          )}
          {diffText != null && (
            <>
              {files.length > 1 && <FileJumpPicker files={files} onPick={jumpTo} />}
              {diffView}
            </>
          )}
        </div>
        </div>
      </aside>
    </>
  );
}
