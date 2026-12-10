import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

export function ViewFileButton({
  className = "btn btn-sm btn-ghost",
  viewDisabled,
  viewTitle,
  historyDisabledReason,
  onViewFile,
  onHistory,
}: {
  className?: string;
  viewDisabled?: boolean;
  viewTitle?: string;
  historyDisabledReason?: string | null;
  onViewFile: () => void;
  onHistory: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  return (
    <div ref={ref} className="btn-split view-file-split">
      <button type="button" className={`${className} view-file-btn`} disabled={viewDisabled} title={viewTitle} onClick={onViewFile}>
        <Icon name="eye" size={12} /> View file
      </button>
      <button
        type="button"
        className={className}
        title="More file views"
        aria-label="More file views"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((o) => !o)}
      >
        <Icon name="chev" size={11} />
      </button>
      {menuOpen && (
        <div className="btn-split-menu card" role="menu">
          <button
            type="button"
            role="menuitem"
            disabled={historyDisabledReason != null}
            title={historyDisabledReason ?? "Commits that changed this file, with their blame info"}
            onClick={() => {
              setMenuOpen(false);
              onHistory();
            }}
          >
            File history
          </button>
        </div>
      )}
    </div>
  );
}
