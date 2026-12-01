import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { parseRepoBasePaths, useSettingsStore } from "../lib/settings";
import { toast } from "../lib/toast";
import { useUIStore } from "../store";
import type { StackNeighbor } from "../lib/types";
import { Icon } from "./icons";

export function StackNav({ owner, name, number }: { owner: string; name: string; number: number }) {
  const queryClient = useQueryClient();
  const openReview = useUIStore((s) => s.openReview);
  const repoBasePaths = useSettingsStore((s) => s.repoBasePaths);
  const { data } = useQuery({
    queryKey: ["pr-stack-mirror", owner, name, number],
    queryFn: () => api.prStackNeighbors(owner, name, number),
  });
  const open = useMutation({
    mutationFn: (n: number) => api.createReviewForPr(owner, name, n, parseRepoBasePaths(repoBasePaths)),
    onSuccess: (review) => {
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      openReview(review.id);
    },
    onError: (e, n) => toast.error(`Failed to open PR #${n}: ${String(e)}`),
  });
  if (!data?.prev && !data?.next) return null;
  const button = (pr: StackNeighbor | null, label: string, rotate: string) =>
    pr && (
      <button
        className="review-stack-nav-btn"
        title={`${label} in stack: #${pr.number} ${pr.title}${pr.isDraft ? " (draft)" : ""}`}
        aria-label={`${label} in stack: #${pr.number}`}
        disabled={open.isPending}
        onClick={() => open.mutate(pr.number)}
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
