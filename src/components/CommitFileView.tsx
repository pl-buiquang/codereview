import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Diff, Hunk } from "react-diff-view";
import { fileAtCommitQuery, type BlameRepo } from "../lib/blame";
import { buildFullFileFile, languageForPath, tokenizeFile } from "../lib/diff";
import { useSyntaxReady } from "../lib/highlight";
import { isRasterImagePath } from "../lib/imageDiff";
import { currentShortcutBindings } from "../lib/settings";
import { actionFor } from "../lib/shortcuts";
import { trackShortcut } from "../lib/activity";
import { isEditableTarget } from "../lib/keyboard";
import { BlameButton } from "./BlameButton";
import { useBlameGutter, type OpenCommitFile } from "./BlameGutter";
import { CommitLinks } from "./CommitLinks";
import { Icon } from "./icons";
import { NavButtons } from "./NavButtons";

export function CommitFileView({
  repo,
  sha,
  path,
  summary,
  blame,
  active = true,
  onToggleBlame,
  onOpenCommit,
  onOpenHistory,
  onClose,
}: {
  repo: BlameRepo;
  sha: string;
  path: string;
  summary?: string;
  blame: boolean;
  active?: boolean;
  onToggleBlame: () => void;
  onOpenCommit: OpenCommitFile;
  onOpenHistory: (sha: string, path: string) => void;
  onClose: () => void;
}) {
  const raster = isRasterImagePath(path);
  const source = useQuery({ ...fileAtCommitQuery(repo.repoId, sha, path), enabled: !raster });
  const synthetic = useMemo(
    () => (source.data != null ? buildFullFileFile(path, source.data) : null),
    [source.data, path],
  );
  const syntaxReady = useSyntaxReady(languageForPath(path));
  const tokens = useMemo(() => (synthetic ? tokenizeFile(synthetic) : undefined), [synthetic, syntaxReady]);
  const { renderGutter, error } = useBlameGutter({
    enabled: blame,
    repo,
    headSha: sha,
    headPath: path,
    onOpen: onOpenCommit,
  });

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (actionFor(e, "review", currentShortcutBindings()) === "toggleBlame") {
        e.preventDefault();
        trackShortcut("toggleBlame");
        onToggleBlame();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onClose, onToggleBlame]);

  return (
    <div className="file-alt-view">
      <div className="file-alt-header">
        <NavButtons />
        <span className="file-path" title={path}>
          {path}
        </span>
        <span className="mono muted">@ {sha.slice(0, 7)}</span>
        {summary && (
          <span className="muted file-alt-summary" title={summary}>
            {summary}
          </span>
        )}
        <CommitLinks repo={repo} sha={sha} prNumber={null} />
        <button
          type="button"
          className="btn btn-sm"
          title="Commits that changed this file, up to this one"
          onClick={() => onOpenHistory(sha, path)}
        >
          File history
        </button>
        <BlameButton active={blame} onToggle={onToggleBlame} />
        <button type="button" className="btn-icon" title="Close (Esc)" aria-label="Close file" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div className="file-alt-body">
        {source.isLoading && <p className="muted">Loading file…</p>}
        {source.isError && <p className="error">Could not load file: {String(source.error)}</p>}
        {error != null && <p className="error">Blame failed: {String(error)}</p>}
        {raster && <p className="muted binary-note">Binary file not shown.</p>}
        {synthetic && (
          <Diff
            className={blame ? "blame-on" : undefined}
            viewType="unified"
            diffType="modify"
            hunks={synthetic.hunks}
            tokens={tokens}
            renderGutter={renderGutter}
          >
            {(hunks) => hunks.map((h) => <Hunk key={h.content} hunk={h} />)}
          </Diff>
        )}
      </div>
    </div>
  );
}
