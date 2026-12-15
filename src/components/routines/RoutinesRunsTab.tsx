import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { toast } from "../../lib/toast";
import { timeAgo } from "../../lib/timeAgo";
import { formatDuration, isActiveRun, STATUS_LABEL, useUnseenRoutineRuns } from "../../lib/routines";
import { useAiDisabledReason } from "../../lib/settings";
import { useUIStore } from "../../store";
import type { RoutineRun, RoutineRunStatus } from "../../lib/types";
import { Icon } from "../icons";
import { resumeCommand } from "../SessionsView";
import { RunStatusBadge } from "./RunStatusBadge";
import { RunTranscript } from "./RunTranscript";
import { useResumeSession } from "../../lib/useResumeSession";
import { hostName, hostsQuery, readableRemoteError, useHostStates } from "../../lib/hosts";
import { EVAL_ROLE_LABEL, useShadowEvalEnabled } from "../../lib/shadowEval";
import "../evaluations/evaluations.css";

const ALL_STATUSES = Object.keys(STATUS_LABEL) as RoutineRunStatus[];

/** Sessions → Routines: every run, live and past, with its transcript. */
export function RoutinesRunsTab() {
  const queryClient = useQueryClient();
  const focusRunId = useUIStore((s) => s.routineRunFocus);
  const clearFocus = useUIStore((s) => s.clearRoutineRunFocus);
  const showBoardCard = useUIStore((s) => s.showBoardCard);
  const openReview = useUIStore((s) => s.openReview);
  const [status, setStatus] = useState<RoutineRunStatus | "">("");
  const [routineId, setRoutineId] = useState<number | "">("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const evalEnabled = useShadowEvalEnabled();
  const [includeEval, setIncludeEval] = useState(false);
  const showEvaluation = useUIStore((s) => s.showEvaluation);

  useEffect(() => {
    if (focusRunId != null) {
      setSelectedId(focusRunId);
      clearFocus();
      api
        .routineRunGet(focusRunId)
        .then((run) => run.eval_role != null && setIncludeEval(true))
        .catch(() => {});
    }
  }, [focusRunId, clearFocus]);

  const runs = useQuery({
    queryKey: ["routine-runs", "list", status, routineId, includeEval],
    queryFn: () =>
      api.routineRunList({
        statuses: status ? [status] : undefined,
        routine_id: routineId === "" ? undefined : routineId,
        limit: 200,
        include_eval: includeEval,
      }),
    refetchInterval: 10_000,
  });
  const routines = useQuery({ queryKey: ["routines"], queryFn: api.routineList });
  const harnesses = useQuery({ queryKey: ["ai-harnesses"], queryFn: api.aiHarnesses, staleTime: 60_000 });
  const harnessNames = new Map((harnesses.data ?? []).map((h) => [h.id, h.name]));
  const hosts = useQuery(hostsQuery());
  const hostStates = useHostStates();
  /** A run on a host whose tunnel is down: still running there, the app is not receiving. */
  const disconnected = (run: RoutineRun) =>
    run.host_id != null && isActiveRun(run.status) && hostStates.get(run.host_id)?.state !== "connected" && hostStates.has(run.host_id);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["routine-runs"] });
  const stop = useMutation({ mutationFn: api.routineRunStop, onSuccess: invalidate, onError: (e) => toast.error(String(e)) });
  const aiOff = useAiDisabledReason();
  const resume = useResumeSession();
  const copyCommand = (command: string) =>
    navigator.clipboard.writeText(command).then(
      () => toast.info("Resume command copied to clipboard"),
      (e) => toast.error(`Could not copy: ${String(e)}`),
    );
  const relaunch = useMutation({
    mutationFn: api.routineRunRelaunch,
    onSuccess: (run) => {
      invalidate();
      setSelectedId(run.id);
    },
    onError: (e) => toast.error(String(e)),
  });

  const list = runs.data ?? [];
  const selected = list.find((r) => r.id === selectedId) ?? null;
  const { unseen, markSeen } = useUnseenRoutineRuns();
  const unseenIds = new Set(unseen.map((r) => r.id));
  // Looking at a finished run is what clears it from the badges.
  const selectedUnseen = selected != null && selected.ended_at != null && selected.seen_at == null;
  useEffect(() => {
    if (selectedUnseen && selectedId != null) markSeen(selectedId);
  }, [selectedUnseen, selectedId, markSeen]);

  const openContext = (run: RoutineRun) => {
    if (run.context.kind === "review") openReview(Number(run.context.id));
    else if (run.context.id) showBoardCard(run.context.id);
  };

  return (
    <div className="routines-runs">
      <div className="routines-runs-list">
        <div className="routines-filters">
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as RoutineRunStatus | "")} aria-label="Status">
            <option value="">All statuses</option>
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          <select
            className="input"
            value={routineId}
            onChange={(e) => setRoutineId(e.target.value === "" ? "" : Number(e.target.value))}
            aria-label="Routine"
          >
            <option value="">All routines</option>
            {(routines.data ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          {(evalEnabled || includeEval) && (
            <label className="routines-filter-check" title="Shadow, reviewer and merge runs of shadow evaluations">
              <input type="checkbox" checked={includeEval} onChange={(e) => setIncludeEval(e.target.checked)} /> Evaluation runs
            </label>
          )}
          {unseen.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => markSeen(null)} title="Clear every unseen run from the badges">
              Mark all seen ({unseen.length})
            </button>
          )}
        </div>
        {runs.isLoading && <p className="muted">Loading…</p>}
        {runs.isError && <p className="form-warning">{String(runs.error)}</p>}
        {!runs.isLoading && list.length === 0 && (
          <p className="muted faint">
            No runs yet. Start one from a board card or a review (⋯ → Routines…).
          </p>
        )}
        {list.map((run) => (
          <button
            key={run.id}
            type="button"
            className={`routine-run-row${run.id === selectedId ? " selected" : ""}${unseenIds.has(run.id) ? " unseen" : ""}`}
            onClick={() => setSelectedId(run.id)}
          >
            <span className="routine-run-title">
              {unseenIds.has(run.id) && <span className="routine-run-unseen-dot" aria-label="Not seen yet" />}
              <strong>{run.routine_name}</strong>
              <span className="muted"> · {run.context_label}</span>
            </span>
            <span className="routine-run-meta">
              {run.eval_role != null && (
                <span className="badge" data-testid="run-eval-badge" title="Part of a shadow evaluation">
                  {EVAL_ROLE_LABEL[run.eval_role]}
                </span>
              )}
              {run.host_id != null && (
                <span className="badge" title="Runs on a remote host" data-testid="run-host-badge">
                  {hostName(hosts.data, run.host_id)}
                </span>
              )}
              {disconnected(run) && <span className="badge badge-danger">disconnected</span>}
              <RunStatusBadge status={run.status} />
              <span className="muted">{timeAgo(run.started_at ?? run.queued_at)}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="routines-run-detail">
        {!selected && <p className="muted faint">Select a run to see its transcript.</p>}
        {selected && (
          <>
            <div className="routine-run-head">
              <div>
                <h2 className="sessions-group-head">
                  {selected.routine_name} <span className="muted">· {selected.context_label}</span>
                </h2>
                <p className="cr-sub">
                  <RunStatusBadge status={selected.status} />{" "}
                  {formatDuration(selected.started_at, selected.ended_at)}
                  {selected.cost_usd > 0 && ` · $${selected.cost_usd.toFixed(2)}`}
                  {selected.num_turns > 0 && ` · ${selected.num_turns} turns`}
                  {` · ${harnessNames.get(selected.harness) ?? selected.harness}`}
                  {selected.host_id != null && ` · on ${hostName(hosts.data, selected.host_id)}`}
                  {disconnected(selected) && (
                    <>
                      {" "}
                      <span
                        className="badge badge-danger"
                        title="The run goes on at the host. The transcript resumes when the connection is back."
                      >
                        disconnected
                      </span>
                    </>
                  )}
                </p>
              </div>
              <div className="routine-run-actions">
                {selected.context.id || selected.context.kind === "board" ? (
                  selected.context.kind !== "board" && (
                    <button type="button" className="btn btn-sm" onClick={() => openContext(selected)}>
                      Open {selected.context.kind === "review" ? "review" : "card"}
                    </button>
                  )
                ) : null}
                {selected.eval_id != null && (
                  <button type="button" className="btn btn-sm" onClick={() => showEvaluation(selected.eval_id!)}>
                    Open evaluation
                  </button>
                )}
                {isActiveRun(selected.status) ? (
                  <button type="button" className="btn btn-sm" disabled={stop.isPending} onClick={() => stop.mutate(selected.id)}>
                    Stop
                  </button>
                ) : selected.eval_role != null ? null : (
                  <button type="button" className="btn btn-sm" disabled={relaunch.isPending || aiOff != null}
                    title={aiOff ?? undefined}
                    onClick={() => relaunch.mutate(selected.id)}
                  >
                    Run again
                  </button>
                )}
                {!isActiveRun(selected.status) && selected.host_id == null && selected.session_id && selected.cwd && (() => {
                  const cmd = resumeCommand({ cwd: selected.cwd, session_id: selected.session_id, harness: selected.harness });
                  return (
                  <div className="btn-split">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={resume.isPending || cmd === null}
                      title={cmd === null ? `No resume command for harness ${selected.harness}` : `Open a new terminal running: ${cmd}`}
                      onClick={() => resume.mutate({ session_id: selected.session_id!, cwd: selected.cwd!, harness: selected.harness })}
                    >
                      <Icon name="terminal" size={13} /> Resume
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={cmd === null}
                      title={cmd === null ? `No resume command for harness ${selected.harness}` : `Copy: ${cmd}`}
                      aria-label="Copy resume command"
                      onClick={() => cmd && copyCommand(cmd)}
                    >
                      <Icon name="copy" size={12} />
                    </button>
                  </div>
                  );
                })()}
              </div>
            </div>
            {selected.note && <p className="muted">Note: {selected.note}</p>}
            {selected.cwd && <p className="muted routine-cwd">{selected.cwd}</p>}
            {selected.error && <p className="form-warning">{selected.host_id != null ? readableRemoteError(selected.error) : selected.error}</p>}
            {selected.status === "needs_attention" && selected.result_text && (
              <p className="form-warning">{selected.result_text.split("\n").find((l) => l.trim().startsWith("NEEDS_ATTENTION:"))}</p>
            )}
            <RunTranscript runId={selected.id} active={isActiveRun(selected.status)} harness={selected.harness} />
          </>
        )}
      </div>
    </div>
  );
}
