import type { MutableRefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { confirmDialog } from "../lib/confirm";
import { toast } from "../lib/toast";
import { useResumeSession } from "../lib/useResumeSession";
import type { ReviewDetail } from "../lib/types";
import { useUIStore } from "../store";

/** Header actions of a virtual PR a routine opened on a GitHub PR: resume its session, open the PR's review, push. */
export function FixupReviewActions({
  detail,
  bodyRef,
}: {
  detail: ReviewDetail;
  bodyRef: MutableRefObject<string | null>;
}) {
  const queryClient = useQueryClient();
  const openReview = useUIStore((s) => s.openReview);
  const closeReview = useUIStore((s) => s.closeReview);
  const { review, target } = detail;
  const runId = review.routine_run_id;
  const sourceId = target.source_target_id;
  const isDraft = review.status === "draft";

  const run = useQuery({
    queryKey: ["routine-run", runId],
    queryFn: () => api.routineRunGet(runId!),
    enabled: runId != null,
  });
  const resume = useResumeSession();
  const sourceReviews = useQuery({
    queryKey: ["target-reviews", sourceId],
    queryFn: () => api.listTargetReviews(sourceId!),
    enabled: sourceId != null,
  });
  const sourceReview = sourceReviews.data?.[0];

  const merge = useMutation({
    mutationFn: async () => {
      await api.updateReview(review.id, bodyRef.current ?? review.body, "approve");
      return api.approveMergeReview(review.id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["review", review.id] });
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      queryClient.invalidateQueries({ queryKey: ["target-reviews", review.target_id] });
      toast.success(`Pushed ${target.head_ref} to the PR.`);
      closeReview();
    },
    onError: (e) => toast.error(`Push failed:\n${String(e)}`),
  });

  if (runId == null && sourceId == null) return null;
  const session = run.data?.session_id && run.data.cwd ? { session_id: run.data.session_id, cwd: run.data.cwd, harness: run.data.harness } : null;

  return (
    <>
      {runId != null && (
        <button
          className="btn"
          disabled={!session || resume.isPending}
          title={session ? "Open the routine's session in a new terminal" : "The routine run has no session to resume"}
          onClick={() => session && resume.mutate(session)}
        >
          Resume session
        </button>
      )}
      {sourceReview && (
        <button
          className="btn"
          title={`Open the review of ${sourceReview.target.title}`}
          onClick={() => openReview(sourceReview.review.id, sourceReview.repo_id)}
        >
          Original PR review
        </button>
      )}
      {sourceId != null && isDraft && (
        <button
          className="btn btn-primary"
          disabled={merge.isPending}
          title={`Push ${target.head_ref} to origin (never forced), then lock this review`}
          onClick={async () => {
            if (
              await confirmDialog({
                title: "Approve & merge",
                message: `Push the commits of ${target.head_ref} to the PR branch on origin? This cannot be undone from here.`,
                confirmLabel: "Push",
                danger: true,
              })
            )
              merge.mutate();
          }}
        >
          {merge.isPending ? (
            <>
              <span className="spinner" /> Pushing…
            </>
          ) : (
            "Approve & merge"
          )}
        </button>
      )}
    </>
  );
}
