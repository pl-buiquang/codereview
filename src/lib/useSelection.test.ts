import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSelection } from "./useSelection";

const setup = (rows: string[], universe?: string[]) =>
  renderHook(({ rows, universe }) => useSelection(rows, universe), { initialProps: { rows, universe } });

describe("useSelection", () => {
  it("toggles one row and selects a shift range in row order", () => {
    const { result } = setup(["a", "b", "c", "d"]);
    act(() => result.current.toggleRow(0, false));
    act(() => result.current.toggleRow(2, true));
    expect(result.current.visibleSelected).toEqual(["a", "b", "c"]);
    act(() => result.current.toggleRow(1, false));
    expect(result.current.visibleSelected).toEqual(["a", "c"]);
  });

  it("dedups keys shown on several rows", () => {
    const { result } = setup(["a", "b", "a", "c"]);
    act(() => result.current.toggleRow(2, false));
    expect(result.current.isSelected("a")).toBe(true);
    expect(result.current.visibleSelected).toEqual(["a"]);
    act(() => result.current.toggleAll());
    expect(result.current.visibleSelected).toEqual(["a", "b", "c"]);
    expect(result.current.allSelected).toBe(true);
    act(() => result.current.toggleAll());
    expect(result.current.someSelected).toBe(false);
  });

  it("leaving select mode clears the selection", () => {
    const { result } = setup(["a", "b"]);
    act(() => result.current.setActive(true));
    act(() => result.current.setMany(["a", "b"], true));
    act(() => result.current.setActive(false));
    expect(result.current.active).toBe(false);
    expect(result.current.selected.size).toBe(0);
  });

  it("keeps hidden keys of the universe but drops vanished ones", () => {
    const { result, rerender } = setup(["a", "b"], ["a", "b"]);
    act(() => result.current.setMany(["a", "b"], true));
    rerender({ rows: ["a"], universe: ["a", "b"] });
    expect(result.current.visibleSelected).toEqual(["a"]);
    expect(result.current.selected.has("b")).toBe(true);
    rerender({ rows: ["a"], universe: ["a"] });
    expect(result.current.selected.has("b")).toBe(false);
  });
});
