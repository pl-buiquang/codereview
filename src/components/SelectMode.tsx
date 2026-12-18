import { useEffect, useRef } from "react";
import { Icon } from "./icons";

export function SelectModeToggle({ active, onChange }: { active: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      className={`btn btn-sm${active ? " active" : ""}`}
      aria-pressed={active}
      title={active ? "Leave select mode (Esc)" : "Select several rows to act on them together"}
      onClick={() => onChange(!active)}
    >
      <Icon name="check" size={13} /> {active ? "Done selecting" : "Select"}
    </button>
  );
}

/** Wide, full-height checkbox cell: the whole cell toggles, and the click never reaches the row. */
export function SelectCell({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: (shift: boolean) => void;
}) {
  return (
    <span
      className="select-cell"
      onClick={(e) => {
        e.stopPropagation();
        onToggle(e.shiftKey);
      }}
    >
      <input type="checkbox" aria-label={label} checked={checked} readOnly />
    </span>
  );
}

export function SelectAllBox({
  checked,
  indeterminate,
  onToggle,
  label,
}: {
  checked: boolean;
  indeterminate: boolean;
  onToggle: () => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={checked} onChange={onToggle} />;
}
