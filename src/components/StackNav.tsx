import { useCallback, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { currentShortcutBindings, parseRepoBasePaths, useSettingsStore } from "../lib/settings";
import { isEditableTarget } from "../lib/keyboard";
import { actionFor } from "../lib/shortcuts";
import { trackShortcut } from "../lib/activity";
import { toast } from "../lib/toast";
import { reviewTabId, useUIStore } from "../store";
import type { StackNeighbor } from "../lib/types";
import { Icon } from "./icons";

export interface PrRef {
  owner: string;
  name: string;
  number: number;
}

/** Opens a PR's review from a review tab: reuses its tab when open, otherwise replaces
 *  the current tab or opens a new one. */
export function useOpenPrReview(reviewId: number, replacesTab: boolean) {
  const queryClient = useQueryClient();
  const openReview = useUIStore((s) => s.openReview);
  const replaceReview = useUIStore((s) => s.replaceReview);
  const setActiveTab = useUIStore((s) => s.setActiveTab);
  const repoBasePaths = useSettingsStore((s) => s.repoBasePaths);
  return useMutation({
    mutationFn: (pr: PrRef) => api.createReviewForPr(pr.owner, pr.name, pr.number, parseRepoBasePaths(repoBasePaths)),
    onSuccess: (review) => {
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      const tabId = reviewTabId(review.id);
      if (useUIStore.getState().tabs.some((t) => t.id === tabId)) setActiveTab(tabId);
      else if (replacesTab) replaceReview(reviewId, review.id);
      else openReview(review.id);
    },
    onError: (e, pr) => toast.error(`Failed to open PR #${pr.number}: ${String(e)}`),
  });
}

export function StackNav({
  reviewId,
  owner,
  name,
  number,
  active = true,
}: {
  reviewId: number;
  owner: string;
  name: string;
  number: number;
  active?: boolean;
}) {
  const { data } = useQuery({
    queryKey: ["pr-stack-mirror", owner, name, number],
    queryFn: () => api.prStackNeighbors(owner, name, number),
  });
  const open = useOpenPrReview(reviewId, useSettingsStore((s) => s.stackNavReplacesTab));
  const prev = data?.prev?.number;
  const next = data?.next?.number;
  const pending = open.isPending;
  const openPr = open.mutate;
  const mutate = useCallback((n: number) => openPr({ owner, name, number: n }), [openPr, owner, name]);
  useEffect(() => {
    if (!active || (prev == null && next == null)) return;
    const onKey = (e: KeyboardEvent) => {
      if (pending || isEditableTarget(e.target)) return;
      const action = actionFor(e, "review", currentShortcutBindings());
      const target = action === "stackPrev" ? prev : action === "stackNext" ? next : undefined;
      if (target == null) return;
      e.preventDefault();
      trackShortcut(action as string);
      mutate(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, prev, next, pending, mutate]);
  if (!data?.prev && !data?.next) return null;
  const button = (pr: StackNeighbor | null, label: string, rotate: string) =>
    pr && (
      <button
        className="review-stack-nav-btn"
        title={`${label} in stack: #${pr.number} ${pr.title}${pr.isDraft ? " (draft)" : ""}`}
        aria-label={`${label} in stack: #${pr.number}`}
        disabled={open.isPending}
        onClick={() => mutate(pr.number)}
      >
        <Icon name="chev" size={12} style={{ transform: `rotate(${rotate})` }} />
      </button>
    );
  return (
    <span className="review-stack-nav">
      {button(data.prev, "Previous", "90deg")}
      {button(data.next, "Next", "-90deg")}
    </span>
  );
}
