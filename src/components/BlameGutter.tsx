import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChangeData, RenderGutter } from "react-diff-view";
import { blameIndex, blameQuery, type BlameLine, type BlameRepo } from "../lib/blame";
import { timeAgo } from "../lib/timeAgo";
import type { BlameCommit } from "../lib/types";
import { CommitLinks } from "./CommitLinks";

export type OpenCommitFile = (commit: { sha: string; path: string; summary: string }) => void;

function lineInfo(
  change: ChangeData,
  head: Map<number, BlameLine> | null,
  base: Map<number, BlameLine> | null,
): BlameLine | undefined {
  if (change.type === "delete") return base?.get(change.lineNumber);
  if (change.type === "insert") return head?.get(change.lineNumber);
  return head?.get(change.newLineNumber);
}

function blameTitle(c: BlameCommit): string {
  const date = new Date(c.author_time * 1000).toLocaleString();
  return `${c.sha.slice(0, 10)} · ${c.author_name} · ${date}\n${c.summary}`;
}

function BlameCell({
  line,
  repo,
  onOpen,
}: {
  line: BlameLine | undefined;
  repo: BlameRepo;
  onOpen: OpenCommitFile;
}) {
  if (!line) return <span className="blame-cell blame-none" />;
  const { commit, runStart, age } = line;
  return (
    <span
      className={`blame-cell blame-age-${age}${runStart ? " blame-run-start" : ""}`}
      title={blameTitle(commit)}
      onClick={(e) => {
        e.stopPropagation();
        onOpen({ sha: commit.sha, path: commit.path, summary: commit.summary });
      }}
    >
      {runStart && (
        <>
          <span className="blame-age">{timeAgo(commit.author_time * 1000)}</span>
          <span className="blame-author">{commit.author_name}</span>
          <span className="blame-summary">{commit.summary}</span>
          <CommitLinks repo={repo} sha={commit.sha} prNumber={commit.pr_number} />
        </>
      )}
    </span>
  );
}

export function useBlameGutter({
  enabled,
  repo,
  headSha,
  headPath,
  baseSha,
  basePath,
  onOpen,
}: {
  enabled: boolean;
  repo: BlameRepo;
  headSha: string | null;
  headPath: string | null;
  baseSha?: string | null;
  basePath?: string | null;
  onOpen: OpenCommitFile;
}): { renderGutter: RenderGutter | undefined; error: unknown } {
  const headQuery = useQuery({
    ...blameQuery(repo.repoId, headSha, headPath),
    enabled: enabled && headSha != null && headPath != null,
  });
  const baseQuery = useQuery({
    ...blameQuery(repo.repoId, baseSha ?? null, basePath ?? null),
    enabled: enabled && baseSha != null && basePath != null,
  });
  const head = useMemo(() => (headQuery.data ? blameIndex(headQuery.data) : null), [headQuery.data]);
  const base = useMemo(() => (baseQuery.data ? blameIndex(baseQuery.data) : null), [baseQuery.data]);
  const renderGutter = useMemo<RenderGutter | undefined>(() => {
    if (!enabled) return undefined;
    return ({ change, side, renderDefault }) =>
      side === "old" ? (
        <>
          <BlameCell line={lineInfo(change, head, base)} repo={repo} onOpen={onOpen} />
          <span className="blame-lineno">{renderDefault()}</span>
        </>
      ) : (
        renderDefault()
      );
  }, [enabled, head, base, repo, onOpen]);
  return { renderGutter, error: headQuery.error ?? baseQuery.error };
}
