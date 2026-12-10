import { currentShortcutBindings } from "../lib/settings";
import { formatCombo } from "../lib/shortcuts";

export function blameShortcutLabel(): string {
  const combo = currentShortcutBindings().toggleBlame?.[0];
  return combo ? ` (${formatCombo(combo)})` : "";
}

export function BlameButton({
  active,
  disabledReason,
  onToggle,
}: {
  active: boolean;
  disabledReason?: string | null;
  onToggle: () => void;
}) {
  const disabled = disabledReason != null;
  return (
    <button
      type="button"
      className={`btn btn-sm blame-btn${active ? " active" : ""}`}
      aria-pressed={active}
      disabled={disabled}
      title={disabled ? disabledReason : `${active ? "Hide" : "Show"} blame${blameShortcutLabel()}`}
      onClick={onToggle}
    >
      Blame
    </button>
  );
}
