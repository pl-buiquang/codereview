import { useMemo, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { toast } from "../../lib/toast";
import { parseRepoBasePaths, useAiDisabledReason, useSettingsStore } from "../../lib/settings";
import type { BoardCard, Routine } from "../../lib/types";

interface BatchOption {
  routine: Routine;
  eligible: BoardCard[];
  running: BoardCard[];
  blocked: { card: BoardCard; reason: string }[];
}

const ref = (c: BoardCard) => `${c.repo}#${c.number}`;

function skipSummary(o: BatchOption, skipped: number): string {
  const notApplicable = skipped - o.running.length - o.blocked.length;
  return [
    o.running.length > 0 && `${o.running.length} already running`,
    o.blocked.length > 0 && `${o.blocked.length} blocked`,
    notApplicable > 0 && `${notApplicable} not applicable`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Merge each card's routine options into one entry per routine that fits at least one card. */
export function mergeRoutineOptions(
  cards: BoardCard[],
  perCard: ({ routine: Routine; active_run: unknown; blocked: string | null }[] | undefined)[],
): BatchOption[] {
  const byId = new Map<number, BatchOption>();
  cards.forEach((card, i) => {
    for (const o of perCard[i] ?? []) {
      let entry = byId.get(o.routine.id);
      if (!entry) {
        entry = { routine: o.routine, eligible: [], running: [], blocked: [] };
        byId.set(o.routine.id, entry);
      }
      if (o.active_run) entry.running.push(card);
      else if (o.blocked) entry.blocked.push({ card, reason: o.blocked });
      else entry.eligible.push(card);
    }
  });
  return [...byId.values()].sort((a, b) => b.eligible.length - a.eligible.length || a.routine.name.localeCompare(b.routine.name));
}

/** "Run routine…" on many board cards: one run per card the chosen routine fits, queued behind the
 *  routine concurrency cap. Cards already running it, or blocked, are skipped. */
export function BatchRoutineModal({ cards, onClose }: { cards: BoardCard[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const basePaths = parseRepoBasePaths(useSettingsStore((s) => s.repoBasePaths));
  const aiOff = useAiDisabledReason();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [model, setModel] = useState("");
  const [launching, setLaunching] = useState(false);

  const context = (c: BoardCard) => ({ kind: c.type, id: c.id, base_paths: basePaths });
  const results = useQueries({
    queries: cards.map((c) => ({
      queryKey: ["routine-options", c.type, c.id],
      queryFn: () => api.routineListForContext(context(c)),
    })),
  });
  const loading = results.some((r) => r.isLoading);
  const errors = results.filter((r) => r.isError).length;
  const dataKey = results.map((r) => r.dataUpdatedAt).join(",");
  const options = useMemo(
    () => mergeRoutineOptions(cards, results.map((r) => r.data)),
    [cards, dataKey],
  );
  const selected = options.find((o) => o.routine.id === selectedId && o.eligible.length > 0) ?? null;

  const launch = async (opt: BatchOption) => {
    setLaunching(true);
    const failures: string[] = [];
    for (const c of opt.eligible) {
      try {
        await api.routineLaunch(opt.routine.id, context(c), note, model);
      } catch (e) {
        failures.push(`${ref(c)} — ${String(e)}`);
      }
    }
    setLaunching(false);
    queryClient.invalidateQueries({ queryKey: ["routine-runs"] });
    queryClient.invalidateQueries({ queryKey: ["routine-options"] });
    const launched = opt.eligible.length - failures.length;
    const skipped = cards.length - opt.eligible.length;
    const lines = [
      `${opt.routine.name}: ${launched} launched${skipped ? ` · ${skipped} skipped` : ""}${failures.length ? ` · ${failures.length} failed` : ""}`,
      ...opt.running.map((c) => `${ref(c)} — already running`),
      ...opt.blocked.map(({ card, reason }) => `${ref(card)} — ${reason}`),
      ...failures,
    ];
    (failures.length ? toast.error : skipped ? toast.warning : toast.success)(lines.join("\n"));
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal routine-launch-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        role="dialog"
        aria-modal="true"
        aria-label="Run a routine on the selected cards"
      >
        <div className="modal-header">
          <h3>Run a routine</h3>
          <span className="muted">
            {cards.length} selected card{cards.length === 1 ? "" : "s"}
          </span>
        </div>

        <div className="routine-launch-list">
          {loading && <p className="muted">Loading…</p>}
          {errors > 0 && <p className="form-warning">Could not load routines for {errors} card{errors === 1 ? "" : "s"}.</p>}
          {!loading && options.length === 0 && (
            <p className="muted">No routine fits these cards. Create one in Sessions → Config.</p>
          )}
          {options.map((o) => {
            const skipped = cards.length - o.eligible.length;
            const skipTip = [
              ...o.running.map((c) => `${ref(c)}: already running`),
              ...o.blocked.map(({ card, reason }) => `${ref(card)}: ${reason}`),
            ].join("\n");
            return (
              <div
                key={o.routine.id}
                className={`routine-option${selectedId === o.routine.id && o.eligible.length > 0 ? " selected" : ""}`}
              >
                <button
                  type="button"
                  className="routine-option-main"
                  disabled={o.eligible.length === 0}
                  aria-pressed={selectedId === o.routine.id}
                  onClick={() => setSelectedId(o.routine.id)}
                >
                  <strong>{o.routine.name}</strong>
                  <span className="badge">
                    {o.eligible.length} / {cards.length}
                  </span>
                  {o.routine.needs_worktree && <span className="badge">worktree</span>}
                  {o.routine.description && <span className="muted routine-option-desc">{o.routine.description}</span>}
                </button>
                {skipped > 0 && (
                  <p className="muted" title={skipTip || undefined}>
                    Skips {skipped}: {skipSummary(o, skipped)}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {selected && (
          <div className="routine-launch-opts">
            <textarea
              className="input"
              rows={3}
              placeholder="Extra instructions for every run (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <input
              className="input"
              placeholder={selected.routine.model ? `Model (default: ${selected.routine.model})` : "Model override (optional)"}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>
        )}

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!selected || launching || aiOff != null}
            title={aiOff ?? undefined}
            onClick={() => selected && launch(selected)}
          >
            {launching ? "Starting…" : selected ? `Run on ${selected.eligible.length}` : "Run"}
          </button>
        </div>
      </div>
    </div>
  );
}
