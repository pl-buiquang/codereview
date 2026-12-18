import { describe, expect, it } from "vitest";
import { EMPTY_BOARD_FILTERS, useUIStore } from "../store";
import type { SnapshotRef } from "./types";
import {
  boardFiltersText,
  buildSnapshot,
  diffRefs,
  diffSummary,
  driftMessage,
  isEmptyDiff,
  restoreView,
  sameState,
  stableStringify,
  type BoardViewState,
} from "./workspaceChat";

const ref = (n: number, selected = false): SnapshotRef => ({
  key: `pr:acme/widgets#${n}`,
  kind: "pr",
  ref: `acme/widgets#${n}`,
  title: `PR ${n}`,
  url: `https://github.com/acme/widgets/pull/${n}`,
  selected,
});

const board = (over: Partial<BoardViewState> = {}): BoardViewState => ({
  filters: EMPTY_BOARD_FILTERS,
  query: "",
  viewMode: "list",
  includeDone: false,
  ...over,
});

describe("buildSnapshot", () => {
  it("dedups by key, keeps a selection seen on any copy, and lists selected first", () => {
    const s = buildSnapshot(board(), "", [ref(1), ref(2), ref(1, true), ref(3)], 50);
    expect(s.refs.map((r) => r.ref)).toEqual(["acme/widgets#1", "acme/widgets#2", "acme/widgets#3"]);
    expect(s.refs[0].selected).toBe(true);
    expect(s.total).toBe(3);
  });

  it("caps the refs but counts every item, and a known total wins when larger", () => {
    const s = buildSnapshot(board(), "", [ref(1), ref(2), ref(3)], 2);
    expect(s.refs).toHaveLength(2);
    expect(s.total).toBe(3);
    expect(buildSnapshot(board(), "", [ref(1)], 50, 120).total).toBe(120);
  });

  it("hashes state and refs regardless of key order, and changes with selection or filters", () => {
    const a = buildSnapshot(board(), "", [ref(1), ref(2)], 50);
    const reordered = buildSnapshot(
      { includeDone: false, viewMode: "list", query: "", filters: EMPTY_BOARD_FILTERS },
      "other text",
      [ref(1), ref(2)],
      50,
    );
    expect(reordered.hash).toBe(a.hash);
    expect(buildSnapshot(board(), "", [ref(1), ref(2, true)], 50).hash).not.toBe(a.hash);
    expect(buildSnapshot(board({ query: "x" }), "", [ref(1), ref(2)], 50).hash).not.toBe(a.hash);
  });
});

describe("diffRefs", () => {
  it("reports added, removed and selection flips", () => {
    const d = diffRefs([ref(1), ref(2)], [ref(2, true), ref(3)]);
    expect(d.added.map((r) => r.ref)).toEqual(["acme/widgets#3"]);
    expect(d.removed.map((r) => r.ref)).toEqual(["acme/widgets#1"]);
    expect(d.reselected.map((r) => r.ref)).toEqual(["acme/widgets#2"]);
    expect(diffSummary(d)).toBe("+1 new / −1 removed / 1 selection change");
    const msg = driftMessage(d);
    expect(msg).toContain("Added:\n- pr acme/widgets#3");
    expect(msg).toContain("Removed (no longer in view):\n- pr acme/widgets#1");
    expect(msg).toContain("Now selected:\n- pr acme/widgets#2");
  });

  it("is empty for the same refs", () => {
    expect(isEmptyDiff(diffRefs([ref(1)], [ref(1)]))).toBe(true);
  });
});

describe("restoreView", () => {
  it("requests the saved list selection, or none outside the list view", () => {
    restoreView("board", board({ selectedIds: ["c1", "c2"] }) as unknown as Record<string, unknown>);
    expect(useUIStore.getState().boardSelectionRequest?.ids).toEqual(["c1", "c2"]);
    restoreView("board", board({ selectedIds: null }) as unknown as Record<string, unknown>);
    expect(useUIStore.getState().boardSelectionRequest?.ids).toBeNull();
    useUIStore.getState().clearBoardSelectionRequest();
    restoreView("board", board({ viewMode: "kanban" }) as unknown as Record<string, unknown>);
    expect(useUIStore.getState().boardSelectionRequest).toBeNull();
  });
});

describe("state helpers", () => {
  it("compare state ignoring key order and undefined values", () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: undefined }] })).toBe('{"a":[1,{"d":2}],"b":1}');
    expect(sameState({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameState({ a: 1 }, { a: 2 })).toBe(false);
  });

  it("describe board filters in words", () => {
    const text = boardFiltersText(
      board({ filters: { ...EMPTY_BOARD_FILTERS, repos: ["acme/widgets"], ci: "failing" }, query: "auth" }),
      2,
    );
    expect(text).toBe('list view; Done excluded; repos: acme/widgets; CI: failing; search "auth"; 2 selected');
  });

  it("says Done is included only when the chat and the view both let Done cards through", () => {
    expect(boardFiltersText(board({ viewMode: "kanban", chatIncludeDone: true }), 0)).toBe("kanban view; Done included");
    expect(boardFiltersText(board({ chatIncludeDone: true, includeDone: false }), 0)).toBe("list view; Done excluded");
    expect(boardFiltersText(board({ chatIncludeDone: true, includeDone: true }), 0)).toBe("list view; Done included");
    expect(boardFiltersText(board({ viewMode: "kanban" }), 0)).toBe("kanban view; Done excluded");
  });
});
