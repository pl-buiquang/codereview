import { useSettingsStore } from "../lib/settings";
import { FIXED_SHORTCUTS, SHORTCUT_ACTIONS, formatCombo, resolveBindings } from "../lib/shortcuts";

/**
 * The `?` keyboard-shortcuts overlay. Reuses the existing `.modal-backdrop` /
 * `.modal` pattern: backdrop click and the ✕ button call `onClose`; clicking the
 * panel body is swallowed. Escape is handled by the ReviewView dispatcher, not
 * here, so there is no window listener in this component.
 */
export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const overrides = useSettingsStore((s) => s.shortcutOverrides);
  const bindings = resolveBindings(overrides);
  const rows = [
    ...SHORTCUT_ACTIONS.filter((a) => bindings[a.id].length > 0).map((a) => ({ label: a.label, keys: bindings[a.id] })),
    ...FIXED_SHORTCUTS,
  ];
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal shortcut-help" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Keyboard shortcuts</h3>
          <button className="btn-icon" title="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="shortcut-help-rows">
          {rows.map((r) => (
            <div className="shortcut-help-row" key={r.label}>
              <span className="shortcut-help-keys">
                {r.keys.map((k) => (
                  <kbd key={k}>{formatCombo(k)}</kbd>
                ))}
              </span>
              <span className="shortcut-help-desc">{r.label}</span>
            </div>
          ))}
        </div>
        <p className="muted shortcut-help-footer">Change these in Settings → Shortcuts.</p>
      </div>
    </div>
  );
}
