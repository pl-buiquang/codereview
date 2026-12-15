import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { toast } from "./toast";
import { useUIStore } from "../store";
import type { EvalRole, ShadowEvalStatus } from "./types";

export const SHADOW_EVAL_EVENT = "shadow-eval-updated";

export const EVAL_STATUS_LABEL: Record<ShadowEvalStatus, string> = {
  running: "Running",
  evaluating: "Reviewing",
  merging: "Merging",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const EVAL_ROLE_LABEL: Record<EvalRole | "primary", string> = {
  primary: "primary",
  shadow: "shadow",
  oracle_a: "reviewer A",
  oracle_b: "reviewer B",
  merge: "merge",
};

export const isActiveEval = (status: ShadowEvalStatus) =>
  status === "running" || status === "evaluating" || status === "merging";

export const shadowEvalConfigQuery = { queryKey: ["shadow-eval-config"], queryFn: () => api.shadowEvalSettings() };

export function useShadowEvalEnabled(): boolean {
  const config = useQuery({ ...shadowEvalConfigQuery, staleTime: 60_000 });
  return config.data?.settings.enabled ?? false;
}

function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export function useShadowEvalEvents() {
  const queryClient = useQueryClient();
  const showEvaluation = useUIStore((s) => s.showEvaluation);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen<{ id: number; status: ShadowEvalStatus }>(SHADOW_EVAL_EVENT, ({ payload }) => {
      queryClient.invalidateQueries({ queryKey: ["shadow-evals"] });
      if (payload.status === "done") {
        toast.info("Shadow evaluation ready", { label: "Open", onClick: () => showEvaluation(payload.id) });
      }
    })
      .then((dispose) => (disposed ? dispose() : (unlisten = dispose)))
      .catch((e) => console.warn(`Could not register ${SHADOW_EVAL_EVENT} listener`, e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient, showEvaluation]);
}
