import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { toast } from "../lib/toast";
import { shadowEvalConfigQuery } from "../lib/shadowEval";
import type { AiProfile, ShadowEvalSettings } from "../lib/types";
import { ModelPicker } from "./ModelPicker";
import "./evaluations/evaluations.css";

function ProfileSelect({
  label,
  value,
  empty,
  profiles,
  onChange,
}: {
  label: string;
  value: number | null;
  empty: string;
  profiles: AiProfile[];
  onChange: (id: number | null) => void;
}) {
  return (
    <label className="settings-row">
      <span>{label}</span>
      <select
        className="input"
        aria-label={label}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      >
        <option value="">{empty}</option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} ({p.harness}
            {p.model ? ` · ${p.model}` : ""})
          </option>
        ))}
      </select>
    </label>
  );
}

export function ShadowEvalSection() {
  const queryClient = useQueryClient();
  const config = useQuery(shadowEvalConfigQuery);
  const profiles = useQuery({ queryKey: ["ai-profiles"], queryFn: api.aiProfileList });
  const save = useMutation({
    mutationFn: api.shadowEvalSetSettings,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shadow-eval-config"] });
      queryClient.invalidateQueries({ queryKey: ["ai-profiles"] });
    },
    onError: (e) => toast.error(String(e)),
  });

  const s = config.data?.settings;
  const [model, setModel] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const local = (profiles.data ?? []).filter((p) => p.host_id == null);
  if (!s) {
    return (
      <section className="settings-group">
        <h3>Shadow evaluation</h3>
        {config.error ? <span className="error">{String(config.error)}</span> : <span className="muted">Loading…</span>}
      </section>
    );
  }
  const patch = (p: Partial<ShadowEvalSettings>) => save.mutate({ ...s, ...p });
  const shadowProfile = local.find((p) => p.id === s.shadow_profile_id);
  const toggleRoutine = (key: string, on: boolean) =>
    patch({ routine_keys: on ? [...s.routine_keys, key] : s.routine_keys.filter((k) => k !== key) });

  return (
    <section className="settings-group">
      <h3>Shadow evaluation</h3>
      <div className="settings-row">
        <span id="shadow-eval-enabled-label">Run a shadow of selected routines</span>
        <button
          type="button"
          role="switch"
          aria-checked={s.enabled}
          aria-labelledby="shadow-eval-enabled-label"
          className="switch"
          disabled={save.isPending}
          onClick={() => patch({ enabled: !s.enabled })}
        />
      </div>
      <span className="settings-hint muted">
        Each run of a selected routine also runs, with the same prompt, on the shadow profile in a throwaway clone under{" "}
        <code>{config.data?.scratch_root}</code>. Its pushes, PRs, board edits and notifications are recorded, not
        executed. Two reviewers then compare both outputs blind, and the merger writes one summary, shown in Sessions →
        Evaluations. Off by default; while it is off nothing runs.
      </span>
      {s.enabled && (
        <>
          <ProfileSelect
            label="Shadow profile"
            value={s.shadow_profile_id}
            empty="Shadow (Codex), created when enabled"
            profiles={local}
            onChange={(id) => patch({ shadow_profile_id: id })}
          />
          <div className="settings-row">
            <span>Shadow model</span>
            <ModelPicker
              harness={shadowProfile?.harness ?? "codex"}
              value={model ?? s.shadow_model}
              onChange={(m) => {
                setModel(m);
                window.clearTimeout(timer.current);
                timer.current = window.setTimeout(() => {
                  save.mutate({ ...s, shadow_model: m }, { onSettled: () => setModel(null) });
                }, 500);
              }}
            />
          </div>
          <span className="settings-hint muted">
            Empty uses the profile's model{shadowProfile?.model ? ` (${shadowProfile.model})` : ""}. A Codex shadow needs{" "}
            <code>"allow_full": true</code> in its profile settings: it runs without a sandbox, inside the clone.
          </span>
          <ProfileSelect
            label="Reviewer A"
            value={s.oracle_a_profile_id}
            empty="Default profile"
            profiles={local}
            onChange={(id) => patch({ oracle_a_profile_id: id })}
          />
          <ProfileSelect
            label="Reviewer B"
            value={s.oracle_b_profile_id}
            empty="Shadow profile"
            profiles={local}
            onChange={(id) => patch({ oracle_b_profile_id: id })}
          />
          <label className="settings-row">
            <span>Merged by</span>
            <select
              className="input"
              aria-label="Merged by"
              value={s.merger}
              onChange={(e) => patch({ merger: e.target.value as "a" | "b" })}
            >
              <option value="a">Reviewer A</option>
              <option value="b">Reviewer B</option>
            </select>
          </label>
          <div className="settings-row settings-row-stack">
            <span>Routines</span>
            {(config.data?.routines ?? []).map((r) => (
              <label key={r.key} className="routines-filter-check">
                <input
                  type="checkbox"
                  checked={s.routine_keys.includes(r.key)}
                  onChange={(e) => toggleRoutine(r.key, e.target.checked)}
                />{" "}
                {r.name}
              </label>
            ))}
          </div>
          <span className="settings-hint muted">
            Issue routines only (they start from the default branch). An edited issue routine needs Reset before its
            shadow can run.
          </span>
        </>
      )}
    </section>
  );
}
