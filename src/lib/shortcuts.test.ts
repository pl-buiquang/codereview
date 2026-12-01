import { describe, it, expect } from "vitest";
import {
  actionFor,
  comboFromEvent,
  conflictsOf,
  formatCombo,
  isModified,
  normalizeCombo,
  parseShortcutOverrides,
  resolveBindings,
} from "./shortcuts";

type Mods = Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>>;
const ev = (key: string, mods: Mods = {}, code = "") => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("comboFromEvent", () => {
  it("maps ⌘ to mod on macOS and Ctrl to mod elsewhere", () => {
    expect(comboFromEvent(ev("p", { metaKey: true }), true)).toBe("mod+p");
    expect(comboFromEvent(ev("p", { ctrlKey: true }), false)).toBe("mod+p");
    expect(comboFromEvent(ev("p", { ctrlKey: true }), true)).toBe("ctrl+p");
  });

  it("keeps Shift for letters and named keys, drops it for symbols", () => {
    expect(comboFromEvent(ev("K", { metaKey: true, shiftKey: true }), true)).toBe("mod+shift+k");
    expect(comboFromEvent(ev("?", { shiftKey: true }), true)).toBe("?");
    expect(comboFromEvent(ev("ArrowRight", { metaKey: true, shiftKey: true }), true)).toBe("mod+shift+arrowright");
    expect(comboFromEvent(ev(" "), true)).toBe("space");
  });

  it("reads the physical letter when ⌥ composes a character on macOS", () => {
    expect(comboFromEvent(ev("∂", { altKey: true }, "KeyD"), true)).toBe("alt+d");
  });

  it("ignores a lone modifier press", () => {
    expect(comboFromEvent(ev("Shift", { shiftKey: true }), true)).toBeNull();
    expect(comboFromEvent(ev("Meta", { metaKey: true }), true)).toBeNull();
  });
});

describe("actionFor with the default bindings", () => {
  const mac = resolveBindings({}, true);
  const other = resolveBindings({}, false);

  it("matches the global shortcuts", () => {
    expect(actionFor(ev("p", { metaKey: true }), "global", mac, true)).toBe("palette");
    expect(actionFor(ev("p", { ctrlKey: true }), "global", other, false)).toBe("palette");
    expect(actionFor(ev("PageUp", { ctrlKey: true }), "global", mac, true)).toBe("prevTab");
    expect(actionFor(ev("PageDown", { ctrlKey: true }), "global", other, false)).toBe("nextTab");
  });

  it("uses ⌘ for back/forward on macOS and Alt elsewhere", () => {
    expect(actionFor(ev("ArrowLeft", { metaKey: true }), "global", mac, true)).toBe("navBack");
    expect(actionFor(ev("ArrowRight", { altKey: true }), "global", other, false)).toBe("navForward");
    expect(actionFor(ev("ArrowLeft", { altKey: true }), "global", mac, true)).toBeNull();
    expect(actionFor(ev("ArrowLeft", { metaKey: true, shiftKey: true }), "global", mac, true)).toBeNull();
  });

  it("matches the review keys and rejects extra modifiers", () => {
    expect(actionFor(ev("]"), "review", mac, true)).toBe("nextFile");
    expect(actionFor(ev("j"), "review", mac, true)).toBe("cursorDown");
    expect(actionFor(ev("?", { shiftKey: true }), "review", mac, true)).toBe("toggleHelp");
    expect(actionFor(ev(" "), "review", mac, true)).toBe("togglePrDetails");
    expect(actionFor(ev("f", { metaKey: true }), "review", mac, true)).toBe("find");
    expect(actionFor(ev("j", { metaKey: true }), "review", mac, true)).toBeNull();
    expect(actionFor(ev("p"), "global", mac, true)).toBeNull();
  });

  it("leaves actions without a default unbound", () => {
    expect(mac.stackNext).toEqual([]);
    expect(mac.goBoard).toEqual([]);
  });
});

describe("overrides", () => {
  it("replace the defaults, and an empty list unbinds", () => {
    const b = resolveBindings({ nextFile: ["l"], prevFile: [], stackNext: ["mod+shift+arrowright"] }, true);
    expect(actionFor(ev("l"), "review", b, true)).toBe("nextFile");
    expect(actionFor(ev("]"), "review", b, true)).toBeNull();
    expect(actionFor(ev("["), "review", b, true)).toBeNull();
    expect(actionFor(ev("ArrowRight", { metaKey: true, shiftKey: true }), "review", b, true)).toBe("stackNext");
  });

  it("are sanitized: unknown actions and non-strings are dropped", () => {
    expect(parseShortcutOverrides({ nextFile: ["l", 3, "l"], bogus: ["x"], prevFile: "x" })).toEqual({ nextFile: ["l"] });
    expect(parseShortcutOverrides(null)).toEqual({});
    expect(parseShortcutOverrides(["x"])).toEqual({});
  });
});

describe("conflictsOf", () => {
  it("flags actions sharing a combo, and clashes with fixed shortcuts", () => {
    const c = conflictsOf(resolveBindings({ goBoard: ["mod+p"], comment: ["escape"] }, true), true);
    expect(c.goBoard).toContain("Quick access — search reviews");
    expect(c.palette).toContain("Go to Board");
    expect(c.comment).toContain("a fixed shortcut");
    expect(c.nextFile).toBeUndefined();
  });
});

describe("formatting", () => {
  it("renders macOS symbols and spelled-out modifiers elsewhere", () => {
    expect(formatCombo("mod+shift+k", true)).toBe("⌘⇧K");
    expect(formatCombo("mod+shift+k", false)).toBe("Ctrl + Shift + K");
    expect(formatCombo("alt+arrowleft", false)).toBe("Alt + ←");
    expect(formatCombo("?", true)).toBe("?");
    expect(formatCombo("space", true)).toBe("Space");
  });

  it("normalizes modifier order and ctrl off macOS", () => {
    expect(normalizeCombo("shift+mod+k", true)).toBe("mod+shift+k");
    expect(normalizeCombo("ctrl+pageup", false)).toBe("mod+pageup");
  });

  it("treats Shift alone as unmodified", () => {
    expect(isModified("shift+k")).toBe(false);
    expect(isModified("alt+k")).toBe(true);
    expect(isModified("j")).toBe(false);
  });
});
