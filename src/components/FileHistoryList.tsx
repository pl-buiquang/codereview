import { useEffect } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { fileHistoryQuery, type BlameRepo } from "../lib/blame";
import { timeAgo } from "../lib/timeAgo";
import type { OpenCommitFile } from "./BlameGutter";
import { CommitLinks } from "./CommitLinks";
import { Icon } from "./icons";
import { NavButtons } from "./NavButtons";

export function FileHistoryList({
  repo,
  sha,
  path,
  active = true,
  onOpenVersion,
  onClose,
}: {
  repo: BlameRepo;
  sha: string;
  path: string;
  active?: boolean;
  onOpenVersion: OpenCommitFile;
  onClose: () => void;
}) {
  const query = useInfiniteQuery(fileHistoryQuery(repo.repoId, sha, path));
  const entries = query.data?.pages.flat() ?? [];

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onClose]);

  return (
    <div className="file-alt-view">
      <div className="file-alt-header">
        <NavButtons />
        <span className="file-alt-kind">History</span>
        <span className="file-path" title={path}>
          {path}
        </span>
        <button type="button" className="btn-icon" title="Close (Esc)" aria-label="Close history" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div className="file-alt-body">
        {query.isLoading && <p className="muted">Loading history…</p>}
        {query.isError && <p className="error">History failed: {String(query.error)}</p>}
        {query.isSuccess && entries.length === 0 && <p className="muted">No commits touch this file.</p>}
        <ul className="file-history-list">
          {entries.map((e) => (
            <li key={e.commit.sha}>
              <button
                type="button"
                className={`file-history-row${e.commit.sha === sha ? " current" : ""}`}
                title={`${e.commit.sha.slice(0, 10)} · ${new Date(e.commit.author_time * 1000).toLocaleString()}\n${e.commit.subject}`}
                onClick={() => onOpenVersion({ sha: e.commit.sha, path: e.path, summary: e.commit.subject })}
              >
                <span className="blame-age">{timeAgo(e.commit.author_time * 1000)}</span>
                <span className="blame-author">{e.commit.author_name}</span>
                <span className="blame-summary">{e.commit.subject}</span>
                {e.path !== path && <span className="muted file-history-path">{e.path}</span>}
                <span className="mono muted">{e.commit.sha.slice(0, 7)}</span>
                <CommitLinks repo={repo} sha={e.commit.sha} prNumber={e.pr_number} />
              </button>
            </li>
          ))}
        </ul>
        {query.hasNextPage && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    </div>
  );
}
