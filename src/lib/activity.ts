import { useEffect, useRef } from "react";
import { invoke as rawInvoke } from "@tauri-apps/api/core";
import type { HomeSection, Tab } from "../store";

export interface ActivityStatus {
  enabled: boolean;
  dir: string;
  bytes: number;
}

export type ActivityEvent = Record<string, unknown> & { kind: string; ts: string };

const FLUSH_MS = 5000;
const SHORTCUT_WINDOW_MS = 500;
const MAX_STRING = 120;
const MAX_LIST = 10;
const FREE_TEXT_KEYS = /^(body|text|message|prompt|content|instructions|reply|summary|title|description|note)$/i;

let enabled = false;
let queue: ActivityEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;
let lastShortcutAt = -Infinity;

export function activityEnabled(): boolean {
  return enabled;
}

export function setActivityEnabled(on: boolean) {
  enabled = on;
  if (!on) {
    queue = [];
    if (timer) clearTimeout(timer);
    timer = null;
  } else {
    listenForHide();
  }
}

const shortString = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_STRING;

export function activityArgs(args: unknown): Record<string, unknown> | undefined {
  if (args == null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (FREE_TEXT_KEYS.test(key)) continue;
    if (value === null || typeof value === "number" || typeof value === "boolean" || shortString(value)) {
      out[key] = value;
    } else if (Array.isArray(value) && value.length <= MAX_LIST && value.every(shortString)) {
      out[key] = value;
    }
  }
  return out;
}

interface ViewState {
  tabs: Tab[];
  activeTabId: string;
  homeSection: HomeSection;
  homeRepoId: number | null;
}

export function activityView(state: ViewState): Record<string, unknown> {
  const tab = state.tabs.find((t) => t.id === state.activeTabId);
  const kind = tab?.kind ?? "home";
  if (kind === "home") {
    return state.homeRepoId != null ? { tab: kind, repoId: state.homeRepoId } : { tab: kind, section: state.homeSection };
  }
  if (kind === "review") return { tab: kind, reviewId: tab?.reviewId ?? null, repoId: tab?.repoId ?? null };
  return { tab: kind };
}

export function track(kind: string, fields: Record<string, unknown> = {}) {
  if (!enabled) return;
  queue.push({ ...fields, kind, ts: new Date().toISOString() });
  if (timer == null) timer = setTimeout(flushActivity, FLUSH_MS);
}

export function trackShortcut(id: string) {
  lastShortcutAt = Date.now();
  track("shortcut", { id });
}

export function inputSource(now = Date.now()): "key" | "click" {
  return now - lastShortcutAt <= SHORTCUT_WINDOW_MS ? "key" : "click";
}

export function trackPane(pane: string, open: boolean, fields: Record<string, unknown> = {}) {
  track("ui", { ...fields, pane, open, via: inputSource() });
}

export function usePaneActivity(pane: string, open: boolean, fields?: Record<string, unknown>) {
  const previous = useRef(open);
  const latestFields = useRef(fields);
  latestFields.current = fields;
  useEffect(() => {
    if (previous.current === open) return;
    previous.current = open;
    trackPane(pane, open, latestFields.current);
  }, [pane, open]);
}

export function flushActivity() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (queue.length === 0) return;
  const events = queue;
  queue = [];
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  rawInvoke("activity_record", { events }).catch(() => {});
}

function listenForHide() {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushActivity();
  });
  window.addEventListener("pagehide", flushActivity);
}
