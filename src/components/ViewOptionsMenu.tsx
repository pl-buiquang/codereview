import { useEffect, useRef, useState } from "react";
import type { ViewType } from "react-diff-view";
import { FOCUS_LEVELS } from "../lib/focus";
import type { FocusView } from "../lib/types";
import { blameShortcutLabel } from "./BlameButton";
import { FocusGenerate, FocusLevelSelect, type FocusActions, type GenerateFocus } from "./Focus";
import { Icon } from "./icons";

export function ViewOptionsMenu({
  viewType,
  setViewType,
  blame,
  onToggleBlame,
  blameDisabledReason,
  focusView,
  focusActions,
  generateFocus,
  claudeAvailable,
}: {
  viewType: ViewType;
  setViewType: (v: ViewType) => void;
  blame: boolean;
  onToggleBlame: () => void;
  blameDisabledReason: string | null;
  focusView: FocusView | null;
  focusActions: FocusActions;
  generateFocus: GenerateFocus;
  claudeAvailable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const generating = focusView?.focus.status === "generating" || generateFocus.isPending;
  const hasFocus = focusView?.focus.planned_at != null;
  const levelLabel = hasFocus ? FOCUS_LEVELS.find((l) => l.value === focusView!.focus.level)?.label : null;
  const blameDisabled = blameDisabledReason != null;

  return (
    <div ref={ref} className="view-options">
      <button
        type="button"
        className="btn btn-sm view-options-trigger"
        title="View options"
        aria-label="View options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        View options:
        <span className="view-options-states">
          <span title={viewType === "split" ? "Split view" : "Unified view"}>
            <Icon name={viewType === "split" ? "split" : "unified"} size={13} />
          </span>
          {blame && (
            <span title="Blame on">
              <Icon name="person" size={13} />
            </span>
          )}
          {generating ? (
            <span className="spinner" title="Generating focus" />
          ) : (
            levelLabel &&
            focusView!.focus.level !== "off" && (
              <span title={`Focus: ${levelLabel}`}>
                <Icon name="focus" size={13} />
              </span>
            )
          )}
        </span>
        <Icon name="chev" size={11} />
      </button>
      {open && (
        <div className="btn-split-menu card view-options-panel" role="menu">
          <div className="view-options-row">
            <span className="view-options-label">Layout</span>
            <div className="view-toggle">
              <button className={viewType === "split" ? "active" : ""} onClick={() => setViewType("split")}>
                Split
              </button>
              <button className={viewType === "unified" ? "active" : ""} onClick={() => setViewType("unified")}>
                Unified
              </button>
            </div>
          </div>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={blame}
            className="view-options-item"
            disabled={blameDisabled}
            title={blameDisabled ? blameDisabledReason : `${blame ? "Hide" : "Show"} blame${blameShortcutLabel()}`}
            onClick={onToggleBlame}
          >
            <span className="view-options-check">{blame ? "✓" : ""}</span> Blame
          </button>
          <hr className="btn-split-menu-separator" />
          <div className="view-options-row">
            <span className="view-options-label">Focus</span>
            {hasFocus && !generating ? (
              <FocusLevelSelect level={focusView!.focus.level} onChange={focusActions.setLevel} />
            ) : (
              <FocusGenerate
                key={focusView?.focus.planned_at ?? "none"}
                view={focusView}
                claudeAvailable={claudeAvailable}
                generate={generateFocus}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
