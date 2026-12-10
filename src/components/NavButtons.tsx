import { goBack, goForward, useNavAvailability } from "../lib/navHistory";
import { currentShortcutBindings } from "../lib/settings";
import { formatCombo } from "../lib/shortcuts";

function hint(id: string): string {
  const combo = currentShortcutBindings()[id]?.[0];
  return combo ? ` (${formatCombo(combo)})` : "";
}

export function NavButtons() {
  const { canBack, canForward } = useNavAvailability();
  return (
    <span className="nav-buttons">
      <button
        type="button"
        className="btn-icon"
        disabled={!canBack}
        title={`Back${hint("navBack")}`}
        aria-label="Back"
        onClick={goBack}
      >
        ‹
      </button>
      <button
        type="button"
        className="btn-icon"
        disabled={!canForward}
        title={`Forward${hint("navForward")}`}
        aria-label="Forward"
        onClick={goForward}
      >
        ›
      </button>
    </span>
  );
}
