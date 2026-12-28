import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { BoardFilters, ConversationFiltersState, InboxFilters } from "../store";
import { useUIStore } from "../store";
import { useSettingsStore } from "./settings";
import type { BoardViewMode } from "./settings";
import type { SnapshotRef, WorkspaceChatScope, WorkspaceSnapshot } from "./types";

export interface BoardViewState {
  filters: BoardFilters;
  query: string;
  viewMode: BoardViewMode;
  includeDone: boolean;
  chatIncludeDone?: boolean;
  selectedIds?: string[] | null;
}

export interface InboxViewState {
  filters: InboxFilters;
}

export interface ConversationsViewState {
  filters: ConversationFiltersState;
}

export type ViewState = BoardViewState | InboxViewState | ConversationsViewState;

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function buildSnapshot(
  state: ViewState,
  filtersText: string,
  items: SnapshotRef[],
  max: number,
  knownTotal = 0,
): WorkspaceSnapshot {
  const seen = new Map<string, SnapshotRef>();
  for (const item of items) {
    const prev = seen.get(item.key);
    if (!prev) seen.set(item.key, item);
    else if (item.selected && !prev.selected) seen.set(item.key, { ...prev, selected: true });
  }
  const unique = [...seen.values()];
  const ordered = [...unique.filter((r) => r.selected), ...unique.filter((r) => !r.selected)];
  const refs = ordered.slice(0, Math.max(0, max));
  const hash = fnv1a(
    stableStringify({ state, refs: refs.map((r) => `${r.selected ? "*" : ""}${r.key}`) }),
  );
  return { state: state as unknown as Record<string, unknown>, filtersText, refs, total: Math.max(unique.length, knownTotal), hash };
}

export interface RefsDiff {
  added: SnapshotRef[];
  removed: SnapshotRef[];
  reselected: SnapshotRef[];
}

export function diffRefs(saved: SnapshotRef[], current: SnapshotRef[]): RefsDiff {
  const before = new Map(saved.map((r) => [r.key, r]));
  const after = new Map(current.map((r) => [r.key, r]));
  return {
    added: current.filter((r) => !before.has(r.key)),
    removed: saved.filter((r) => !after.has(r.key)),
    reselected: current.filter((r) => {
      const b = before.get(r.key);
      return b != null && !!b.selected !== !!r.selected;
    }),
  };
}

export function isEmptyDiff(d: RefsDiff): boolean {
  return d.added.length === 0 && d.removed.length === 0 && d.reselected.length === 0;
}

export function sameState(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

function refLine(r: SnapshotRef): string {
  const detail = r.detail ? ` (${r.detail})` : "";
  return `- ${r.kind} ${r.ref} "${r.title}"${detail} ${r.url}`;
}

export function driftMessage(d: RefsDiff): string {
  const parts = ["The items in view changed since we started. Fetch the new ones as before if you need them."];
  if (d.added.length > 0) parts.push(`Added:\n${d.added.map(refLine).join("\n")}`);
  if (d.removed.length > 0) parts.push(`Removed (no longer in view):\n${d.removed.map(refLine).join("\n")}`);
  const sel = d.reselected.filter((r) => r.selected);
  const unsel = d.reselected.filter((r) => !r.selected);
  if (sel.length > 0) parts.push(`Now selected:\n${sel.map(refLine).join("\n")}`);
  if (unsel.length > 0) parts.push(`No longer selected:\n${unsel.map(refLine).join("\n")}`);
  return parts.join("\n\n");
}

export function diffSummary(d: RefsDiff): string {
  const bits = [];
  if (d.added.length > 0) bits.push(`+${d.added.length} new`);
  if (d.removed.length > 0) bits.push(`−${d.removed.length} removed`);
  if (d.reselected.length > 0) bits.push(`${d.reselected.length} selection change${d.reselected.length > 1 ? "s" : ""}`);
  return bits.join(" / ");
}

export function diffTooltip(d: RefsDiff): string {
  return [
    ...d.added.map((r) => `+ ${r.ref} ${r.title}`),
    ...d.removed.map((r) => `− ${r.ref} ${r.title}`),
    ...d.reselected.map((r) => `${r.selected ? "☑" : "☐"} ${r.ref} ${r.title}`),
  ].join("\n");
}

const list = (label: string, values: string[]) => (values.length > 0 ? `${label}: ${values.join(", ")}` : null);
const one = (label: string, value: string | null | undefined) => (value ? `${label}: ${value}` : null);
const join = (parts: (string | null | false)[]) => parts.filter(Boolean).join("; ");

export function boardFiltersText(s: BoardViewState, selectedCount: number): string {
  const f = s.filters;
  return join([
    `${s.viewMode} view`,
    s.chatIncludeDone && (s.viewMode !== "list" || s.includeDone) ? "Done included" : "Done excluded",
    list("repos", f.repos),
    list("authors", f.authors),
    one("status", f.status),
    one("CI", f.ci),
    one("merge", f.merge),
    f.needsAction && "needs action only",
    one("stack", f.stack),
    list("tags", f.tags),
    f.untagged && "untagged cards",
    list("excluding tags", f.excludeTags),
    s.viewMode === "list" && s.query.trim() !== "" && `search "${s.query.trim()}"`,
    selectedCount > 0 && `${selectedCount} selected`,
  ]);
}

export function inboxFiltersText(s: InboxViewState): string {
  const f = s.filters;
  return join([
    list("repos", f.repos),
    list("authors", f.authors),
    one("type", f.type),
    one("review", f.review),
    one("status", f.status),
    one("reason", f.reason),
    one("author kind", f.flag),
    f.unread && "unread only",
    f.unrequested && "unrequested included",
  ]);
}

export function conversationsFiltersText(s: ConversationsViewState): string {
  const f = s.filters;
  return join([
    f.subjectIds.length > 0 && `${f.subjectIds.length} specific PR/issue${f.subjectIds.length > 1 ? "s" : ""}`,
    list("repos", f.repos),
    f.pinned && "pinned only",
    f.unread && "unread only",
    f.unresolved && "unresolved only",
    f.showBots && "bots included",
    f.showIgnored && "ignored included",
  ]);
}

export function restoreView(scope: WorkspaceChatScope, state: Record<string, unknown>) {
  const ui = useUIStore.getState();
  if (scope === "board") {
    const s = state as unknown as BoardViewState;
    ui.setBoardFilters(s.filters);
    ui.setBoardListQuery(s.query ?? "");
    const settings = useSettingsStore.getState();
    if (s.viewMode) settings.setBoardViewMode(s.viewMode);
    if (s.includeDone != null) settings.setBoardListIncludeDone(s.includeDone);
    if (s.chatIncludeDone != null) settings.setWorkspaceChatIncludeDone(s.chatIncludeDone);
    if (s.viewMode === "list") ui.requestBoardSelection(s.selectedIds ?? null);
  } else if (scope === "inbox_new") {
    const s = state as unknown as InboxViewState;
    ui.setInboxFilters({ ...s.filters, bucket: null });
  } else {
    const s = state as unknown as ConversationsViewState;
    ui.setConversationFilters(s.filters);
    ui.setInboxFilters({ bucket: "conversations" });
  }
}

interface WorkspaceViews {
  views: Partial<Record<WorkspaceChatScope, WorkspaceSnapshot>>;
  publish: (scope: WorkspaceChatScope, snapshot: WorkspaceSnapshot | null) => void;
  open: { board: boolean; inbox: boolean };
  setOpen: (page: "board" | "inbox", open: boolean) => void;
  activeChat: Partial<Record<WorkspaceChatScope, number>>;
  setActiveChat: (scope: WorkspaceChatScope, id: number | null) => void;
}

export const useWorkspaceViews = create<WorkspaceViews>((set) => ({
  views: {},
  publish: (scope, snapshot) =>
    set((s) => {
      const views = { ...s.views };
      if (snapshot) views[scope] = snapshot;
      else delete views[scope];
      return { views };
    }),
  open: { board: false, inbox: false },
  setOpen: (page, open) => set((s) => ({ open: { ...s.open, [page]: open } })),
  activeChat: {},
  setActiveChat: (scope, id) =>
    set((s) => {
      const activeChat = { ...s.activeChat };
      if (id == null) delete activeChat[scope];
      else activeChat[scope] = id;
      return { activeChat };
    }),
}));

export function usePublishWorkspaceView(
  scope: WorkspaceChatScope,
  active: boolean,
  state: ViewState,
  filtersText: string,
  items: SnapshotRef[],
  knownTotal = 0,
) {
  const max = useSettingsStore((s) => s.workspaceChatMaxItems);
  const snapshot = useMemo(
    () => buildSnapshot(state, filtersText, items, max, knownTotal),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stableStringify(state), filtersText, stableStringify(items), max, knownTotal],
  );
  const publish = useWorkspaceViews((s) => s.publish);
  useEffect(() => {
    if (!active) return;
    publish(scope, snapshot);
  }, [scope, active, snapshot, publish]);
  useEffect(() => {
    if (!active) return;
    return () => publish(scope, null);
  }, [scope, active, publish]);
}
