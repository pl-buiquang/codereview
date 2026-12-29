import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";

export const DB_CHANGED_EXTERNALLY_EVENT = "db-changed-externally";

function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export function useExternalDbRefresh(reviewId: number, active: boolean) {
  const queryClient = useQueryClient();
  const activeRef = useRef(active);
  const staleRef = useRef(false);
  activeRef.current = active;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen(DB_CHANGED_EXTERNALLY_EVENT, () => {
      if (activeRef.current) queryClient.invalidateQueries({ queryKey: ["review", reviewId] });
      else staleRef.current = true;
    })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch((e) => console.warn("Could not register db-changed listener", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient, reviewId]);

  useEffect(() => {
    if (!active || !staleRef.current) return;
    staleRef.current = false;
    queryClient.invalidateQueries({ queryKey: ["review", reviewId] });
  }, [active, queryClient, reviewId]);
}
