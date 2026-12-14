import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "./api";
import { toast } from "./toast";
import { useUIStore } from "../store";
import type { ExplainerStatus, ExplainerUpdated } from "./types";

export const EXPLAINER_UPDATED_EVENT = "explainer-updated";

/** The `crexp://` scheme serves the explainer pages; WebView2 and Android rewrite custom schemes to http. */
export function explainerBase(): string {
  return /Windows|Android/i.test(navigator.userAgent) ? "http://crexp.localhost" : "crexp://localhost";
}

/** URL of a page under the explainers root. `version` busts the webview cache when regenerated. */
export function explainerUrl(rel: string, version?: string | null): string {
  return `${explainerBase()}/${rel}${version ? `?v=${encodeURIComponent(version)}` : ""}`;
}

export interface ExplainerAction {
  label: string;
  title: string;
  /** Opens the pane without starting a run. */
  viewOnly: boolean;
  disabled: boolean;
}

/** The review header entry for a status (undefined while it loads). `blocked` says why a run can't start. */
export function explainerAction(status: ExplainerStatus | undefined, blocked: string | null): ExplainerAction {
  if (!status) return { label: "PR explainer", title: "Loading…", viewOnly: true, disabled: true };
  switch (status.state) {
    case "running":
      return { label: "Generating PR explainer…", title: "Open the PR explainer", viewOnly: true, disabled: false };
    case "ready":
      return { label: "View PR explainer", title: "The visual explainer of this PR", viewOnly: true, disabled: false };
    case "stale":
      return {
        label: "View PR explainer (outdated)",
        title: "Generated for an earlier head of this PR; regenerate it in the pane",
        viewOnly: true,
        disabled: false,
      };
    default:
      return {
        label: "Generate PR explainer",
        title: blocked ?? "Draw this PR as one visual page: TL;DR, diagrams, change map, commits and a review guide",
        viewOnly: false,
        disabled: blocked != null,
      };
  }
}

export const explainerStatusKey = (reviewId: number) => ["explainer-status", reviewId] as const;

export function useExplainerStatus(reviewId: number) {
  return useQuery({
    queryKey: explainerStatusKey(reviewId),
    queryFn: () => api.explainerStatus(reviewId),
  });
}

/** "Open the explainer pane of this review" requests: the review's header owns the pane. */
export const useExplainerUi = create<{
  request: number | null;
  open: (reviewId: number) => void;
  clear: () => void;
}>((set) => ({
  request: null,
  open: (reviewId) => set({ request: reviewId }),
  clear: () => set({ request: null }),
}));

/** Start the PR explainer of a review. */
export async function runExplainer(reviewId: number, queryClient: ReturnType<typeof useQueryClient>) {
  try {
    await api.explainerRun(reviewId);
  } catch (e) {
    toast.error(`Could not start the PR explainer:\n${String(e)}`);
  }
  queryClient.invalidateQueries({ queryKey: explainerStatusKey(reviewId) });
}

function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

/** What "View" on a finished run's toast does: the review's pane, else the page in the browser. */
export function viewFinished(payload: ExplainerUpdated): (() => void) | null {
  if (payload.kind === "pr" && payload.review_id != null) {
    const id = payload.review_id;
    return () => {
      useUIStore.getState().openReview(id);
      useExplainerUi.getState().open(id);
    };
  }
  const path = payload.path;
  return path ? () => void api.openInDefaultApp(path).catch((e) => toast.error(String(e))) : null;
}

/** Keep explainer statuses fresh from the backend's events and announce finished runs. Mount once, at the app root. */
export function useExplainerEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listen<ExplainerUpdated>(EXPLAINER_UPDATED_EVENT, ({ payload }) => {
      queryClient.invalidateQueries({ queryKey: ["explainer-status"] });
      const what = payload.kind === "plan" ? "Plan explainer" : "PR explainer";
      if (payload.status === "done") {
        queryClient.invalidateQueries({ queryKey: ["board"] });
        const view = viewFinished(payload);
        toast.info(`${what} ready`, view ? { label: "View", onClick: view } : undefined);
      } else if (payload.status === "failed") {
        toast.error(`${what} failed:\n${payload.error ?? "unknown error"}`);
      }
    })
      .then((dispose) => (disposed ? dispose() : (unlisten = dispose)))
      .catch((e) => console.warn(`Could not register ${EXPLAINER_UPDATED_EVENT} listener`, e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient]);
}
