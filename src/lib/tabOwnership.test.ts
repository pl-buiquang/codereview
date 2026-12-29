import { describe, expect, it } from "vitest";
import { DEFAULT_TAB_OWNERSHIP, parseTabOwnership, tabOwnerStyle } from "./tabOwnership";

describe("tab ownership", () => {
  it("falls back field by field to the defaults", () => {
    expect(parseTabOwnership(null)).toEqual(DEFAULT_TAB_OWNERSHIP);
    expect(
      parseTabOwnership({ mine: { enabled: true, color: "red", indicator: "left" }, others: { indicator: "diagonal" } }),
    ).toEqual({
      mine: { enabled: true, color: DEFAULT_TAB_OWNERSHIP.mine.color, indicator: "left" },
      others: DEFAULT_TAB_OWNERSHIP.others,
    });
  });

  it("styles only enabled groups with a known owner", () => {
    const o = parseTabOwnership({ mine: { enabled: true }, others: { enabled: false } });
    expect(tabOwnerStyle(o, true)).toEqual(o.mine);
    expect(tabOwnerStyle(o, false)).toBeNull();
    expect(tabOwnerStyle(o, null)).toBeNull();
    expect(tabOwnerStyle({ ...o, others: { ...o.others, enabled: true } }, false)).toEqual({ ...o.others, enabled: true });
  });
});
