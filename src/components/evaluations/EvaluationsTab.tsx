import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { toast } from "../../lib/toast";
import { timeAgo } from "../../lib/timeAgo";
import { formatDuration, STATUS_LABEL } from "../../lib/routines";
import { EVAL_ROLE_LABEL, EVAL_STATUS_LABEL, isActiveEval } from "../../lib/shadowEval";
import { useUIStore } from "../../store";
import type { ShadowEval, ShadowEvalStatus } from "../../lib/types";
import { Markdown } from "../Markdown";
import "./evaluations.css";

const STATUS_TONE: Record<ShadowEvalStatus, string> = {
  running: "",
  evaluating: "",
  merging: "",
  done: "eval-badge-done",
  failed: "eval-badge-failed",
  cancelled: "",
};

function EvalStatusBadge({ status }: { status: ShadowEvalStatus }) {
  return <span className={`badge ${STATUS_TONE[status]}`}>{EVAL_STATUS_LABEL[status]}</span>;
}

function progressText(e: ShadowEval): string {
  switch (e.status) {
    case "running":
      return "The primary and shadow runs are going. The review starts when both have ended.";
    case "evaluating":
      return "Two reviewers are comparing the outputs, blind.";
    case "merging":
      return "The merger is writing the summary.";
    default:
      return "";
  }
}

function Detail({ e }: { e: ShadowEval }) {
  const queryClient = useQueryClient();
  const showRoutineRun = useUIStore((s) => s.showRoutineRun);
  const remove = useMutation({
    mutationFn: () => api.shadowEvalDelete(e.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["shadow-evals"] }),
    onError: (err) => toast.error(String(err)),
  });
  const label = (side: "A" | "B") => (e.labels ? e.labels[side] : null);
  return (
    <>
      <div className="routine-run-head">
        <div>
          <h2 className="sessions-group-head">
            {e.routine_key} <span className="muted">· {e.context_label}</span>
          </h2>
          <p className="cr-sub">
            <EvalStatusBadge status={e.status} /> {timeAgo(e.created_at)}
            {e.finished_at && ` · ${formatDuration(e.created_at, e.finished_at)}`}
            {e.labels && ` · A = ${label("A")}, B = ${label("B")}`}
            {` · merged by reviewer ${e.merger.toUpperCase()}`}
          </p>
        </div>
        <div className="routine-run-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={isActiveEval(e.status) || remove.isPending}
            title={isActiveEval(e.status) ? "Stop its runs first" : "Delete the evaluation and its artifacts folder"}
            onClick={() => remove.mutate()}
          >
            Delete
          </button>
        </div>
      </div>
      {e.error && <p className="form-warning">{e.error}</p>}
      {isActiveEval(e.status) && <p className="muted">{progressText(e)}</p>}
      <table className="eval-runs">
        <tbody>
          {e.runs.map((r) => (
            <tr key={r.run_id}>
              <td>{EVAL_ROLE_LABEL[r.role]}</td>
              <td>{STATUS_LABEL[r.status]}</td>
              <td className="muted">
                {r.harness}
                {r.model && ` · ${r.model}`}
              </td>
              <td className="muted">{formatDuration(r.started_at, r.ended_at)}</td>
              <td className="muted">{r.cost_usd > 0 ? `$${r.cost_usd.toFixed(2)}` : ""}</td>
              <td>
                <button type="button" className="link-button" onClick={() => showRoutineRun(r.run_id)}>
                  Transcript
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted routine-cwd" title="Artifacts: both diffs and final messages, the reviews, the simulated side effects">
        {e.scratch_dir}
      </p>
      {e.summary_md ? (
        <div className="eval-summary">
          <Markdown source={e.summary_md} />
        </div>
      ) : (
        !isActiveEval(e.status) && <p className="muted faint">No summary.</p>
      )}
    </>
  );
}

export function EvaluationsTab() {
  const focus = useUIStore((s) => s.evaluationFocus);
  const clearFocus = useUIStore((s) => s.clearEvaluationFocus);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    if (focus != null) {
      setSelectedId(focus);
      clearFocus();
    }
  }, [focus, clearFocus]);

  const evals = useQuery({
    queryKey: ["shadow-evals"],
    queryFn: () => api.shadowEvalList(200),
    refetchInterval: (q) => ((q.state.data ?? []).some((e) => isActiveEval(e.status)) ? 10_000 : false),
  });
  const list = evals.data ?? [];
  const selected = list.find((e) => e.id === selectedId) ?? null;

  return (
    <div className="routines-runs">
      <div className="routines-runs-list">
        {evals.isLoading && <p className="muted">Loading…</p>}
        {evals.isError && <p className="form-warning">{String(evals.error)}</p>}
        {!evals.isLoading && list.length === 0 && (
          <p className="muted faint">
            No evaluations yet. With shadow evaluation on, every run of a selected routine gets a shadow run and a
            review here.
          </p>
        )}
        {list.map((e) => (
          <button
            key={e.id}
            type="button"
            className={`routine-run-row${e.id === selectedId ? " selected" : ""}`}
            onClick={() => setSelectedId(e.id)}
          >
            <span className="routine-run-title">
              <strong>{e.routine_key}</strong>
              <span className="muted"> · {e.context_label}</span>
            </span>
            <span className="routine-run-meta">
              <EvalStatusBadge status={e.status} />
              <span className="muted">{timeAgo(e.created_at)}</span>
            </span>
            {e.verdict && <span className="eval-verdict">{e.verdict}</span>}
          </button>
        ))}
      </div>
      <div className="routines-run-detail">
        {selected ? <Detail e={selected} /> : <p className="muted faint">Select an evaluation to see its summary.</p>}
      </div>
    </div>
  );
}
