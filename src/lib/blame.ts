import { useCallback, useReducer } from "react";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api } from "./api";
import type { DiffViewType } from "./settings";
import type { BlameCommit, BlameResult } from "./types";

export const HISTORY_PAGE_SIZE = 100;

export function blameQuery(repoId: number, sha: string | null, path: string | null) {
  return queryOptions({
    queryKey: ["file-blame", repoId, sha, path],
    queryFn: () => api.fileBlame(repoId, sha!, path!),
    enabled: sha != null && path != null,
    staleTime: Infinity,
  });
}

export function fileAtCommitQuery(repoId: number, sha: string, path: string) {
  return queryOptions({
    queryKey: ["file-at-commit", repoId, sha, path],
    queryFn: () => api.fileAtCommit(repoId, sha, path),
    staleTime: Infinity,
  });
}

export function fileHistoryQuery(repoId: number, sha: string, path: string) {
  return infiniteQueryOptions({
    queryKey: ["file-history", repoId, sha, path],
    queryFn: ({ pageParam }) =>
      api.fileHistory({ repoId, sha, path, skip: pageParam, limit: HISTORY_PAGE_SIZE }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.length < HISTORY_PAGE_SIZE ? undefined : pages.length * HISTORY_PAGE_SIZE,
    staleTime: Infinity,
  });
}

export interface BlameLine {
  commit: BlameCommit;
  runStart: boolean;
  age: number;
}

const DAY = 86_400;
const AGE_STEPS = [7 * DAY, 30 * DAY, 182 * DAY, 365 * DAY];

export function ageBucket(authorTime: number, nowSecs: number): number {
  const age = nowSecs - authorTime;
  const i = AGE_STEPS.findIndex((step) => age < step);
  return i === -1 ? AGE_STEPS.length : i;
}

export function blameIndex(result: BlameResult, nowSecs = Date.now() / 1000): Map<number, BlameLine> {
  const commits = new Map(result.commits.map((c) => [c.sha, c]));
  const lines = new Map<number, BlameLine>();
  let prevSha: string | null = null;
  let prevEnd = -1;
  for (const run of result.runs) {
    const commit = commits.get(run.sha);
    if (!commit) continue;
    const age = ageBucket(commit.author_time, nowSecs);
    const continues = prevSha === run.sha && prevEnd === run.start_line;
    for (let i = 0; i < run.count; i++) {
      lines.set(run.start_line + i, { commit, runStart: i === 0 && !continues, age });
    }
    prevSha = run.sha;
    prevEnd = run.start_line + run.count;
  }
  return lines;
}

export interface DiffViewMode {
  viewType: DiffViewType;
  blame: boolean;
  beforeBlame: DiffViewType | null;
}

export type DiffViewModeAction =
  | { type: "setViewType"; viewType: DiffViewType }
  | { type: "toggleBlame" }
  | { type: "enableBlame" };

export function diffViewModeReducer(state: DiffViewMode, action: DiffViewModeAction): DiffViewMode {
  switch (action.type) {
    case "setViewType":
      if (state.blame && action.viewType === "split") {
        return { viewType: "split", blame: false, beforeBlame: null };
      }
      return { ...state, viewType: action.viewType };
    case "enableBlame":
      if (state.blame) return state;
      return { viewType: "unified", blame: true, beforeBlame: state.viewType };
    case "toggleBlame":
      if (!state.blame) return diffViewModeReducer(state, { type: "enableBlame" });
      return { viewType: state.beforeBlame ?? state.viewType, blame: false, beforeBlame: null };
  }
}

export function useDiffViewMode(initial: DiffViewType) {
  const [state, dispatch] = useReducer(diffViewModeReducer, {
    viewType: initial,
    blame: false,
    beforeBlame: null,
  });
  const setViewType = useCallback(
    (viewType: DiffViewType) => dispatch({ type: "setViewType", viewType }),
    [],
  );
  const toggleBlame = useCallback(() => dispatch({ type: "toggleBlame" }), []);
  const enableBlame = useCallback(() => dispatch({ type: "enableBlame" }), []);
  return { viewType: state.viewType, blame: state.blame, setViewType, toggleBlame, enableBlame };
}

export interface BlameRepo {
  repoId: number;
  owner: string | null;
  name: string | null;
}
