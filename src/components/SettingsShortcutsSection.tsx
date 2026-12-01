import { useEffect, useState } from "react";
import { useSettingsStore } from "../lib/settings";
import {
  FIXED_SHORTCUTS,
  SHORTCUT_ACTIONS,
  comboFromEvent,
  conflictsOf,
  defaultsOf,
  formatCombo,
  resolveBindings,
  type ShortcutAction,
  type ShortcutScope,
} from "../lib/shortcuts";

const GROUPS: { scope: ShortcutScope; title: string; hint: string }[] = [
  { scope: "global", title: "Global", hint: "Work anywhere in the app." },
  { scope: "review", title: "Review", hint: "Work in the active review tab." },
];

function useRecorder(onCombo: (combo: string) => void, recording: boolean, stop: () => void) {
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        stop();
        return;
      }
      const combo = comboFromEvent(e);
      if (combo == null) return;
      onCombo(combo);
      stop();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, onCombo, stop]);
}

function ActionRow({
  action,
  combos,
  overridden,
  conflicts,
}: {
  action: ShortcutAction;
  combos: string[];
  overridden: boolean;
  conflicts: string[] | undefined;
}) {
  const setShortcut = useSettingsStore((s) => s.setShortcut);
  const resetShortcut = useSettingsStore((s) => s.resetShortcut);
  const [recording, setRecording] = useState(false);
  const stop = () => setRecording(false);
  const add = (combo: string) => {
    if (!combos.includes(combo)) setShortcut(action.id, [...combos, combo]);
  };
  useRecorder(add, recording, stop);
  const defaults = defaultsOf(action);

  return (
    <div className="settings-row shortcut-settings-row">
      <span className="shortcut-settings-label">
        <span>{action.label}</span>
        {conflicts && <span className="shortcut-settings-conflict">Also used by {conflicts.join(", ")}</span>}
      </span>
      <span className="shortcut-settings-keys">
        {combos.length === 0 && !recording && <span className="muted">Not set</span>}
        {combos.map((c) => (
          <span key={c} className={`shortcut-chip${conflicts ? " conflict" : ""}`}>
            <kbd>{formatCombo(c)}</kbd>
            <button
              title={`Remove ${formatCombo(c)}`}
              aria-label={`Remove ${formatCombo(c)}`}
              onClick={() => setShortcut(action.id, combos.filter((x) => x !== c))}
            >
              ✕
            </button>
          </span>
        ))}
        {recording ? (
          <span className="shortcut-recording">Press keys… (Esc to cancel)</span>
        ) : (
          <button className="btn btn-sm" onClick={() => setRecording(true)}>
            + Add
          </button>
        )}
        {overridden && (
          <button
            className="btn btn-sm"
            title={defaults.length ? `Back to ${defaults.map((d) => formatCombo(d)).join(", ")}` : "Back to unbound"}
            onClick={() => resetShortcut(action.id)}
          >
            Reset
          </button>
        )}
      </span>
    </div>
  );
}

export function ShortcutsSection() {
  const overrides = useSettingsStore((s) => s.shortcutOverrides);
  const resetAll = useSettingsStore((s) => s.resetAllShortcuts);
  const bindings = resolveBindings(overrides);
  const conflicts = conflictsOf(bindings);

  return (
    <div className="settings-section-narrow">
      <section className="settings-group">
        <h3>Keyboard shortcuts</h3>
        <div className="settings-row">
          <span className="muted">
            Click + Add and press a key combination. Actions marked “Not set” have no default, so give them one to create a new shortcut.
          </span>
          <button className="btn btn-sm" disabled={Object.keys(overrides).length === 0} onClick={resetAll}>
            Reset all
          </button>
        </div>
      </section>
      {GROUPS.map((g) => (
        <section className="settings-group" key={g.scope}>
          <h3>{g.title}</h3>
          <p className="muted settings-hint">{g.hint}</p>
          {SHORTCUT_ACTIONS.filter((a) => a.scope === g.scope).map((a) => (
            <ActionRow
              key={a.id}
              action={a}
              combos={bindings[a.id]}
              overridden={a.id in overrides}
              conflicts={conflicts[a.id]}
            />
          ))}
        </section>
      ))}
      <section className="settings-group">
        <h3>Fixed</h3>
        <p className="muted settings-hint">Built into the app menu or a specific view; not rebindable.</p>
        {FIXED_SHORTCUTS.map((f) => (
          <div className="settings-row shortcut-settings-row" key={f.label}>
            <span>{f.label}</span>
            <span className="shortcut-settings-keys">
              {f.keys.map((k) => (
                <span key={k} className="shortcut-chip">
                  <kbd>{formatCombo(k)}</kbd>
                </span>
              ))}
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}
