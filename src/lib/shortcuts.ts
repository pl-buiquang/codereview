export type ShortcutScope = "global" | "review";

export interface ShortcutAction {
  id: string;
  label: string;
  scope: ShortcutScope;
  defaults: string[];
  macDefaults?: string[];
}

export interface FixedShortcut {
  keys: string[];
  label: string;
}

type KeyEvent = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

export const IS_MAC = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: "palette", label: "Quick access — search reviews", scope: "global", defaults: ["mod+p"] },
  { id: "prevTab", label: "Previous tab", scope: "global", defaults: ["ctrl+pageup"] },
  { id: "nextTab", label: "Next tab", scope: "global", defaults: ["ctrl+pagedown"] },
  { id: "navBack", label: "Navigate back", scope: "global", defaults: ["alt+arrowleft"], macDefaults: ["mod+arrowleft"] },
  { id: "navForward", label: "Navigate forward", scope: "global", defaults: ["alt+arrowright"], macDefaults: ["mod+arrowright"] },
  { id: "goInbox", label: "Go to Inbox", scope: "global", defaults: [] },
  { id: "goBoard", label: "Go to Board", scope: "global", defaults: [] },
  { id: "goReviews", label: "Go to Reviews", scope: "global", defaults: [] },
  { id: "goSessions", label: "Go to Sessions", scope: "global", defaults: [] },
  { id: "goWorktrees", label: "Go to Worktrees", scope: "global", defaults: [] },
  { id: "goRepositories", label: "Go to Repositories", scope: "global", defaults: [] },
  { id: "openSettings", label: "Open Settings", scope: "global", defaults: [] },
  { id: "boardToggleView", label: "Board: switch kanban / list view", scope: "global", defaults: ["mod+l"] },
  { id: "reopenTab", label: "Reopen closed tab", scope: "global", defaults: ["mod+shift+t"] },
  { id: "nextFile", label: "Next file", scope: "review", defaults: ["]"] },
  { id: "prevFile", label: "Previous file", scope: "review", defaults: ["["] },
  { id: "nextThread", label: "Next comment thread", scope: "review", defaults: ["n"] },
  { id: "prevThread", label: "Previous comment thread", scope: "review", defaults: ["p"] },
  { id: "cursorDown", label: "Move line cursor down (active file)", scope: "review", defaults: ["j"] },
  { id: "cursorUp", label: "Move line cursor up (active file)", scope: "review", defaults: ["k"] },
  { id: "comment", label: "Comment on the focused line", scope: "review", defaults: ["c"] },
  { id: "toggleSidebar", label: "Toggle file list sidebar", scope: "review", defaults: ["b"] },
  { id: "jumpToFile", label: "Jump to file", scope: "review", defaults: ["t"] },
  { id: "togglePrDetails", label: "Expand / collapse PR details", scope: "review", defaults: ["space"] },
  { id: "toggleChat", label: "Toggle chat panel", scope: "review", defaults: ["'"] },
  { id: "find", label: "Find in the diff", scope: "review", defaults: ["mod+f"] },
  { id: "toggleHelp", label: "Toggle shortcut help", scope: "review", defaults: ["?"] },
  { id: "toggleBlame", label: "Toggle blame mode", scope: "review", defaults: ["shift+b"] },
  { id: "stackPrev", label: "Previous PR in the stack", scope: "review", defaults: [] },
  { id: "stackNext", label: "Next PR in the stack", scope: "review", defaults: [] },
];

export const FIXED_SHORTCUTS: FixedShortcut[] = [
  { keys: ["mod+w"], label: "Close current tab (app menu)" },
  { keys: ["arrowup", "arrowdown"], label: "Previous / next commit (repository graph) or file (diff preview)" },
  { keys: ["escape"], label: "Close find / help / composer / line cursor" },
];

const ACTION_IDS = new Set(SHORTCUT_ACTIONS.map((a) => a.id));

export type ShortcutOverrides = Record<string, string[]>;
export type Bindings = Record<string, string[]>;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "OS", "Hyper", "Super", "CapsLock", "Fn"]);

function baseKey(e: KeyEvent, isMac: boolean): { key: string; keepShift: boolean; keepAlt: boolean } {
  if (e.key === " ") return { key: "space", keepShift: true, keepAlt: true };
  if (e.key.length !== 1) return { key: e.key.toLowerCase(), keepShift: true, keepAlt: true };
  const code = /^Key([A-Z])$/.exec(e.code) ?? /^Digit(\d)$/.exec(e.code);
  if (code && isMac && e.altKey) return { key: code[1].toLowerCase(), keepShift: true, keepAlt: true };
  const lower = e.key.toLowerCase();
  if (/^[a-z0-9]$/.test(lower)) return { key: lower, keepShift: true, keepAlt: true };
  return { key: lower, keepShift: false, keepAlt: false };
}

export function comboFromEvent(e: KeyEvent, isMac = IS_MAC): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const { key, keepShift, keepAlt } = baseKey(e, isMac);
  const parts: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) parts.push("mod");
  if (isMac ? e.ctrlKey : e.metaKey) parts.push(isMac ? "ctrl" : "meta");
  if (e.altKey && keepAlt) parts.push("alt");
  if (e.shiftKey && keepShift) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

export function normalizeCombo(combo: string, isMac = IS_MAC): string {
  const tokens = combo.split("+");
  const key = tokens.pop() ?? "";
  const mods = new Set(tokens.map((t) => (!isMac && t === "ctrl" ? "mod" : t)));
  const order = isMac ? ["mod", "ctrl", "alt", "shift"] : ["mod", "meta", "alt", "shift"];
  return [...order.filter((m) => mods.has(m)), key].join("+");
}

const KEY_LABELS: Record<string, string> = {
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  escape: "Esc",
  space: "Space",
  enter: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
};

export function formatCombo(combo: string, isMac = IS_MAC): string {
  const tokens = combo.split("+");
  const key = tokens.pop() ?? "";
  const keyLabel = KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
  const shownKey = key.length === 1 && !/[a-z]/.test(key) ? key : keyLabel;
  const macMods: Record<string, string> = { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };
  const otherMods: Record<string, string> = { mod: "Ctrl", meta: "Win", alt: "Alt", shift: "Shift" };
  if (isMac) return tokens.map((t) => macMods[t] ?? t).join("") + shownKey;
  return [...tokens.map((t) => otherMods[t] ?? t), shownKey].join(" + ");
}

export function isModified(combo: string): boolean {
  const tokens = combo.split("+").slice(0, -1);
  return tokens.some((t) => t !== "shift");
}

export function parseShortcutOverrides(v: unknown): ShortcutOverrides {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: ShortcutOverrides = {};
  for (const [id, combos] of Object.entries(v as Record<string, unknown>)) {
    if (!ACTION_IDS.has(id) || !Array.isArray(combos)) continue;
    out[id] = [...new Set(combos.filter((c): c is string => typeof c === "string" && c.length > 0))];
  }
  return out;
}

export function defaultsOf(a: ShortcutAction, isMac = IS_MAC): string[] {
  return (isMac && a.macDefaults) || a.defaults;
}

export function resolveBindings(overrides: ShortcutOverrides, isMac = IS_MAC): Bindings {
  return Object.fromEntries(
    SHORTCUT_ACTIONS.map((a) => [a.id, (overrides[a.id] ?? defaultsOf(a, isMac)).map((c) => normalizeCombo(c, isMac))]),
  );
}

export function actionFor(e: KeyEvent, scope: ShortcutScope, bindings: Bindings, isMac = IS_MAC): string | null {
  const combo = comboFromEvent(e, isMac);
  if (combo == null) return null;
  for (const a of SHORTCUT_ACTIONS) {
    if (a.scope === scope && bindings[a.id]?.includes(combo)) return a.id;
  }
  return null;
}

export function conflictsOf(bindings: Bindings, isMac = IS_MAC): Record<string, string[]> {
  const fixed = new Set(FIXED_SHORTCUTS.flatMap((f) => f.keys.map((k) => normalizeCombo(k, isMac))));
  const out: Record<string, string[]> = {};
  for (const a of SHORTCUT_ACTIONS) {
    const clashes = new Set<string>();
    for (const combo of bindings[a.id] ?? []) {
      if (fixed.has(combo)) clashes.add("a fixed shortcut");
      for (const b of SHORTCUT_ACTIONS) {
        if (b.id !== a.id && (bindings[b.id] ?? []).includes(combo)) clashes.add(b.label);
      }
    }
    if (clashes.size > 0) out[a.id] = [...clashes];
  }
  return out;
}
