import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { AgentSession } from "../lib/types";
import { Icon } from "./icons";
import { isWaiting } from "./SessionsView";

const MARGIN = 8;
const GAP = 4;

export function KebabMenu({
  title,
  label,
  disabled = false,
  className,
  triggerClassName = "btn",
  align = "right",
  children,
}: {
  title: string;
  /** Renders a labelled button instead of the icon-only kebab. */
  label?: ReactNode;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  align?: "left" | "right";
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) =>
      t instanceof Node && (triggerRef.current?.contains(t) || menuRef.current?.contains(t));
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && menuRef.current?.contains(e.target))) close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setStyle({ visibility: "hidden" });
      return;
    }
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const width = menu.offsetWidth;
      const height = menu.scrollHeight;
      const preferred = align === "left" ? anchor.left : anchor.right - width;
      const left = Math.max(MARGIN, Math.min(preferred, window.innerWidth - width - MARGIN));
      const roomBelow = window.innerHeight - anchor.bottom - GAP - MARGIN;
      const roomAbove = anchor.top - GAP - MARGIN;
      if (height <= roomBelow || roomBelow >= roomAbove) {
        setStyle({ left, top: anchor.bottom + GAP, maxHeight: roomBelow });
      } else {
        setStyle({ left, top: anchor.top - GAP - Math.min(height, roomAbove), maxHeight: roomAbove });
      }
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [open, align]);

  return (
    <div ref={triggerRef} className={`kebab-menu${className ? ` ${className}` : ""}`}>
      {label != null ? (
        <button className={triggerClassName} title={title} disabled={disabled} onClick={() => setOpen((v) => !v)}>
          {label}
        </button>
      ) : (
        <button className="btn-icon" title={title} aria-label={title} disabled={disabled} onClick={() => setOpen((v) => !v)}>
          <Icon name="kebab" size={14} />
        </button>
      )}
      {open &&
        createPortal(
          <div ref={menuRef} className="btn-split-menu card kebab-menu-pop" role="menu" style={style}>
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </div>
  );
}

function sessionLabel(s: AgentSession): string {
  const status = isWaiting(s) ? `waiting: ${s.waiting_for ?? "input"}` : s.status;
  return `${s.name ?? s.session_id.slice(0, 8)}${status ? ` · ${status}` : ""}`;
}

export function AgentSessionItems({
  sessions,
  busy,
  disabledReason = null,
  close,
  onFocus,
  onOpenNew,
}: {
  sessions: AgentSession[];
  busy: boolean;
  disabledReason?: string | null;
  close: () => void;
  onFocus: (sessionId: string) => void;
  /** `harness` is set when the user picked one; otherwise the `sessions` profile decides. */
  onOpenNew: (harness?: string) => void;
}) {
  const disabled = busy || disabledReason != null;
  const harnesses = useQuery({ queryKey: ["ai-harnesses"], queryFn: () => api.aiHarnesses(), staleTime: 60_000 });
  const pickable = (harnesses.data ?? []).filter((h) => h.available && h.caps.interactive_tui);
  return (
    <>
      {sessions.map((s) => (
        <button
          key={s.session_id}
          role="menuitem"
          disabled={disabled}
          className="kebab-menu-session"
          title={`Focus agent session: ${sessionLabel(s)}\n${s.cwd}`}
          onClick={() => {
            close();
            onFocus(s.session_id);
          }}
        >
          {isWaiting(s) ? "Waiting" : "Focus"} agent: {s.name ?? s.session_id.slice(0, 8)}
        </button>
      ))}
      {pickable.length <= 1 && (
        <button
          role="menuitem"
          disabled={disabled}
          title={disabledReason ?? "Open a new terminal running Claude in the chat worktree"}
          onClick={() => {
            close();
            onOpenNew();
          }}
        >
          New agent session
        </button>
      )}
      {pickable.length > 1 &&
        pickable.map((h) => (
          <button
            key={h.id}
            role="menuitem"
            disabled={disabled}
            title={`Open a new terminal running ${h.name} instead of the default`}
            onClick={() => {
              close();
              onOpenNew(h.id);
            }}
          >
            New {h.name} session
          </button>
        ))}
    </>
  );
}
