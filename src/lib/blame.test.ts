import { describe, expect, it } from "vitest";
import { ageBucket, blameIndex, diffViewModeReducer, type DiffViewMode } from "./blame";
import type { BlameCommit } from "./types";

const NOW = 1_800_000_000;
const DAY = 86_400;

function commit(sha: string, ageDays: number): BlameCommit {
  return {
    sha,
    author_name: "A",
    author_email: "a@example.com",
    author_time: NOW - ageDays * DAY,
    summary: sha,
    path: "f.ts",
    pr_number: null,
  };
}

describe("blameIndex", () => {
  it("marks the first line of each commit run", () => {
    const idx = blameIndex(
      {
        commits: [commit("a", 1), commit("b", 400)],
        runs: [
          { start_line: 1, count: 2, sha: "a" },
          { start_line: 3, count: 1, sha: "b" },
          { start_line: 4, count: 1, sha: "a" },
        ],
      },
      NOW,
    );
    expect([1, 2, 3, 4].map((l) => idx.get(l)?.runStart)).toEqual([true, false, true, true]);
    expect(idx.get(3)?.commit.sha).toBe("b");
    expect(idx.get(1)?.age).toBe(0);
    expect(idx.get(3)?.age).toBe(4);
  });

  it("merges adjacent runs of the same commit", () => {
    const idx = blameIndex(
      {
        commits: [commit("a", 1)],
        runs: [
          { start_line: 1, count: 1, sha: "a" },
          { start_line: 2, count: 1, sha: "a" },
        ],
      },
      NOW,
    );
    expect(idx.get(2)?.runStart).toBe(false);
  });
});

describe("ageBucket", () => {
  it("buckets by age", () => {
    expect(ageBucket(NOW - 2 * DAY, NOW)).toBe(0);
    expect(ageBucket(NOW - 20 * DAY, NOW)).toBe(1);
    expect(ageBucket(NOW - 100 * DAY, NOW)).toBe(2);
    expect(ageBucket(NOW - 300 * DAY, NOW)).toBe(3);
    expect(ageBucket(NOW - 900 * DAY, NOW)).toBe(4);
  });
});

describe("diffViewModeReducer", () => {
  const split: DiffViewMode = { viewType: "split", blame: false, beforeBlame: null };

  it("forces unified on and restores the previous view type off", () => {
    const on = diffViewModeReducer(split, { type: "toggleBlame" });
    expect(on).toEqual({ viewType: "unified", blame: true, beforeBlame: "split" });
    expect(diffViewModeReducer(on, { type: "toggleBlame" })).toEqual(split);
  });

  it("turns blame off when switching to split", () => {
    const on = diffViewModeReducer(split, { type: "enableBlame" });
    expect(diffViewModeReducer(on, { type: "setViewType", viewType: "split" })).toEqual(split);
  });

  it("keeps blame on when unified is re-selected or enable repeats", () => {
    const on = diffViewModeReducer(split, { type: "enableBlame" });
    expect(diffViewModeReducer(on, { type: "setViewType", viewType: "unified" })).toEqual(on);
    expect(diffViewModeReducer(on, { type: "enableBlame" })).toBe(on);
  });
});
