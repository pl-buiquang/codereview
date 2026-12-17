import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { isEditableTarget } from "../../lib/keyboard";
import { currentShortcutBindings, type DiffViewType } from "../../lib/settings";
import { actionFor } from "../../lib/shortcuts";
import { trackShortcut } from "../../lib/activity";
import type { BlameRepo } from "../../lib/blame";
import type { ChangedFile, WipKind } from "../../lib/types";
import { BlameButton } from "../BlameButton";
import { useBlameGutter, type OpenCommitFile } from "../BlameGutter";
import { DiffViewer } from "../DiffViewer";
import { ViewFileButton } from "../ViewFileButton";
import { Icon } from "../icons";
import "./CommitPanel.css";

export type DiffPreviewTarget =
  | { kind: "commit"; repoId: number; sha: string; file: ChangedFile }
  | {
      kind: "wip";
      repoId: number;
      worktreePath: string | null;
      path: string;
      wipKind: WipKind;
    }
  | { kind: "stash"; repoId: number; worktreePath: string | null; index: number };

export interface DiffPreviewMode {
  viewType: DiffViewType;
  setViewType: (v: DiffViewType) => void;
  blame: boolean;
  toggleBlame: () => void;
}

export function DiffPreview({
  target,
  files,
  index,
  onNavigate,
  onClose,
  keyboard = true,
  mode,
  repo,
  onOpenFile,
  onOpenHistory,
  onOpenCommit,
}: {
  target: DiffPreviewTarget;
  /** Display paths of the list being cycled; only its length and order matter for prev/next. */
  files: string[];
  index: number;
  onNavigate: (index: number) => void;
  onClose: () => void;
  /** Listen for Escape/↑/↓; off while this preview's repo pane is hidden. */
  keyboard?: boolean;
  mode: DiffPreviewMode;
  repo: BlameRepo;
  onOpenFile: (sha: string, path: string) => void;
  onOpenHistory: (sha: string, path: string) => void;
  onOpenCommit: OpenCommitFile;
}) {
  const { viewType, setViewType, blame, toggleBlame } = mode;
  const commit = target.kind === "commit" ? target : null;
  const blameOn = blame && commit != null;
  const { renderGutter, error: blameError } = useBlameGutter({
    enabled: blameOn,
    repo,
    headSha: commit?.sha ?? null,
    headPath: commit && commit.file.status !== "D" ? commit.file.path : null,
    baseSha: commit ? `${commit.sha}^` : null,
    basePath:
      commit && commit.file.status !== "A" && commit.file.deletions !== 0
        ? (commit.file.old_path ?? commit.file.path)
        : null,
    onOpen: onOpenCommit,
  });

  const query = useQuery({
    queryKey:
      target.kind === "commit"
        ? ["commitFileDiff", target.repoId, target.sha, target.file.path, target.file.old_path]
        : target.kind === "stash"
          ? ["stashDiff", target.repoId, target.worktreePath, target.index]
          : ["worktreeFileDiff", target.repoId, target.worktreePath, target.path, target.wipKind],
    queryFn: () => {
      switch (target.kind) {
        case "commit":
          return api.commitFileDiff({
            repoId: target.repoId,
            sha: target.sha,
            path: target.file.path,
            oldPath: target.file.old_path,
          });
        case "stash":
          return api.gitStashDiff(target.repoId, target.worktreePath, target.index);
        case "wip":
          return api.worktreeFileDiff({
            repoId: target.repoId,
            worktreePath: target.worktreePath,
            path: target.path,
            kind: target.wipKind,
          });
      }
    },
  });

  const count = files.length;
  const step = (delta: number) => {
    if (count === 0) return;
    onNavigate((((index + delta) % count) + count) % count);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (
        target.kind === "commit" &&
        !isEditableTarget(e.target) &&
        actionFor(e, "review", currentShortcutBindings()) === "toggleBlame"
      ) {
        e.preventDefault();
        trackShortcut("toggleBlame");
        toggleBlame();
        return;
      }
      // ↑/↓ cycle files (like ‹ / ›) instead of scrolling the diff.
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isEditableTarget(e.target)) return;
      if (count < 2) return;
      e.preventDefault();
      stepRef.current(e.key === "ArrowUp" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, count, keyboard, target.kind, toggleBlame]);

  let title: string;
  if (target.kind === "commit") {
    title = target.file.old_path ? `${target.file.old_path} → ${target.file.path}` : target.file.path;
  } else if (target.kind === "stash") {
    title = `stash@{${target.index}}`;
  } else {
    title = target.path;
  }

  return (
    <div className="diff-preview">
      <div className="dp-header">
        <span className="dp-path" title={title}>
          {title}
        </span>
        {target.kind === "wip" && <span className="dp-kind">{target.wipKind}</span>}
        <div className="view-toggle">
          <button className={viewType === "split" ? "active" : ""} onClick={() => setViewType("split")}>
            Split
          </button>
          <button
            className={viewType === "unified" ? "active" : ""}
            onClick={() => setViewType("unified")}
          >
            Unified
          </button>
        </div>
        <BlameButton
          active={blameOn}
          disabledReason={commit ? null : "Blame works on commits only"}
          onToggle={toggleBlame}
        />
        {commit && (
          <ViewFileButton
            className="btn btn-sm"
            viewDisabled={commit.file.status === "D"}
            viewTitle={commit.file.status === "D" ? "File was deleted in this commit" : "View the full file at this commit"}
            onViewFile={() => onOpenFile(commit.sha, commit.file.path)}
            onHistory={() => onOpenHistory(commit.sha, commit.file.path)}
          />
        )}
        <div className="dp-nav">
          <button
            type="button"
            className="btn"
            disabled={count < 2}
            onClick={() => step(-1)}
            aria-label="Previous file"
          >
            ‹
          </button>
          {count > 0 && (
            <span className="dp-pos">
              {index + 1} / {count}
            </span>
          )}
          <button
            type="button"
            className="btn"
            disabled={count < 2}
            onClick={() => step(1)}
            aria-label="Next file"
          >
            ›
          </button>
        </div>
        <button type="button" className="dp-close" onClick={onClose} aria-label="Close preview">
          <Icon name="x" />
        </button>
      </div>
      <div className="dp-body">
        {query.isLoading && <p className="muted">Loading diff…</p>}
        {query.isError && <p className="error">Diff failed: {String(query.error)}</p>}
        {blameOn && blameError != null && <p className="error">Blame failed: {String(blameError)}</p>}
        {query.data != null && (
          <DiffViewer
            diffText={query.data}
            viewType={viewType}
            className={blameOn ? "blame-on" : undefined}
            renderGutter={renderGutter}
          />
        )}
      </div>
    </div>
  );
}
