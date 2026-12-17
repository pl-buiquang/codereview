import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { explainerUrl, runExplainer, useExplainerStatus } from "../lib/explainer";
import { toast } from "../lib/toast";
import { useArtifactsEnabled } from "../lib/artifacts";
import type { ExplainerStatus } from "../lib/types";

export function explainerNote(status: ExplainerStatus | undefined): string | null {
  switch (status?.state) {
    case "running":
      return status.rel ? "Generating a new explainer… This is the previous one." : "Generating the explainer…";
    case "stale":
      return "Generated for an earlier head of this PR. Regenerate it for the latest commits.";
    case "none":
      return "No explainer yet.";
    default:
      return null;
  }
}

/** The PR explainer of a review, full width over the review: the routine's page in an iframe. */
export function ExplainerPane({
  reviewId,
  blocked,
  onClose,
}: {
  reviewId: number;
  /** Why a run can't start (AI off, no Claude), or null. */
  blocked: string | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const status = useExplainerStatus(reviewId).data;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const running = status?.state === "running";
  const note = explainerNote(status);
  const artifactsEnabled = useArtifactsEnabled();
  const publish = useMutation({
    mutationFn: () => api.explainerPublish(reviewId),
    onSuccess: (warnings) => {
      if (warnings.length) toast.warning(`Published, with warnings:\n${warnings.join("\n")}`);
      else toast.info("Published the explainer to the PR's Artifacts tab");
      queryClient.invalidateQueries({ queryKey: ["pr-artifacts"] });
      queryClient.invalidateQueries({ queryKey: ["board"] });
    },
    onError: (e) => toast.error(String(e)),
  });
  const publishable = artifactsEnabled && !!status?.rel?.startsWith("pr/");
  const publishBlocked =
    status?.state === "stale"
      ? "Generated for an earlier head: regenerate it first"
      : running
        ? "Wait for the run to finish"
        : null;
  return (
    <>
      <div className="quick-view-backdrop" onClick={onClose} />
      <aside className="file-view-pane quick-view-expanded explainer-pane" aria-label="PR explainer">
        <div className="file-view-pane-header">
          <span className="file-path">PR explainer</span>
          {running && (
            <span className="muted">
              <span className="spinner" /> Generating…
            </span>
          )}
          {status && !running && (
            <button
              className="btn btn-sm"
              disabled={blocked != null}
              title={blocked ?? "Run the PR explainer routine again"}
              onClick={() => void runExplainer(reviewId, queryClient)}
            >
              {status.state === "none" ? "Generate" : "Regenerate"}
            </button>
          )}
          {publishable && (
            <button
              className="btn btn-sm"
              disabled={publishBlocked != null || publish.isPending}
              title={publishBlocked ?? "Publish this page as the PR's “Explainer” artifact on GitHub"}
              onClick={() => publish.mutate()}
            >
              {publish.isPending ? "Publishing…" : "Publish to GitHub"}
            </button>
          )}
          {status?.path && (
            <button
              className="btn btn-sm"
              title={status.path}
              onClick={() => void api.openInDefaultApp(status.path!).catch((e) => toast.error(String(e)))}
            >
              Open in browser
            </button>
          )}
          <button className="btn-icon" title="Close (Esc)" onClick={onClose}>
            ✕
          </button>
        </div>
        {note && <p className="image-diff-note">{note}</p>}
        {status?.rel && (
          <iframe className="explainer-frame" title="PR explainer" src={explainerUrl(status.rel, status.generated_at)} />
        )}
      </aside>
    </>
  );
}
