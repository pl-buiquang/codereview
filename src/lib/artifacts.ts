import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { BoardMeta, PrArtifact } from "./types";

export const ARTIFACTS_SETTINGS_KEY = ["gh-artifacts-settings"];

export function useArtifactsEnabled(): boolean {
  const q = useQuery({ queryKey: ARTIFACTS_SETTINGS_KEY, queryFn: api.ghArtifactsSettings, staleTime: 60_000 });
  return q.data?.enabled ?? false;
}

export const prArtifactsKey = (owner: string, name: string, number: number) => ["pr-artifacts", owner, name, number];

export function usePrArtifacts(owner: string, name: string, number: number, refresh = false) {
  const enabled = useArtifactsEnabled();
  const queryClient = useQueryClient();
  const known = enabled && !!owner && !!name && number > 0;
  const key = prArtifactsKey(owner, name, number);
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.prArtifactsList(owner, name, number),
    enabled: known,
  });
  useEffect(() => {
    if (!known || !refresh) return;
    let live = true;
    api
      .prArtifactsRefresh(owner, name, number)
      .then((arts) => live && queryClient.setQueryData(key, arts))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [known, refresh, owner, name, number]);
  return { enabled, artifacts: query.data ?? [], query };
}

export function isHtmlArtifact(a: PrArtifact): boolean {
  return a.type === "embedded_html";
}

export function isStaleArtifact(a: PrArtifact, head: string | null | undefined): boolean {
  return !!a.commit_oid && !!head && a.commit_oid !== head;
}

export function artifactsTabUrl(prUrl: string): string {
  return `${prUrl.replace(/\/+$/, "")}/artifacts`;
}

export function canSyncAsArtifact(meta: BoardMeta, cardType: "pr" | "issue" | undefined): boolean {
  return cardType === "pr" && meta.kind === "file" && /\.(md|markdown|html?)$/i.test(meta.value);
}

export function pushedNames(meta: BoardMeta[]): Set<string> {
  return new Set(meta.map((m) => m.gh_artifact_name).filter((n): n is string => !!n));
}

export const ARTIFACT_IFRAME_SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";
