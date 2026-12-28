import { useEffect, useRef, useState } from "react";
import type { ItemReasonKind } from "../lib/types";
import { CiChecksPopover, type PrRef } from "./CiChecksPopover";
import { Icon } from "./icons";

const REASON_LABEL: Record<ItemReasonKind, string> = {
  assigned: "assigned",
  mention: "mention",
  direct_review: "review",
  team_review: "team review",
  author: "authored",
  watch: "watched repo",
};

export function ReasonBadge({ reason, detail }: { reason: ItemReasonKind; detail?: string }) {
  const label = REASON_LABEL[reason] ?? reason;
  const team = reason === "team_review" && detail ? ` · ${detail.split("/")[1] ?? detail}` : "";
  return (
    <span className="chip" title={detail || undefined}>
      {label}
      {team}
    </span>
  );
}

export function BotBadge() {
  return (
    <span className="chip" title="Authored by a bot">
      <Icon name="bot" size={11} /> bot
    </span>
  );
}

export function UnrequestedBadge() {
  return (
    <span className="chip" title="Open PR in a watched repo: nobody requested your review, assigned or mentioned you">
      <Icon name="eye" size={11} /> unrequested
    </span>
  );
}

export function StaleBadge() {
  return (
    <span className="chip warn" title="No longer matches any GitHub search (e.g. review request removed)">
      stale
    </span>
  );
}

export function TypeBadge({ type }: { type: "issue" | "pr" }) {
  if (type === "pr") return <span className="badge badge-pr">PR</span>;
  return <span className="badge">issue</span>;
}

export function StatusPill({ state, isDraft }: { state: string | null; isDraft: boolean }) {
  if (isDraft && (!state || state === "open"))
    return <span className="badge badge-draft">draft</span>;
  if (!state) return null;
  const kind =
    state === "open" ? "badge-open" : state === "merged" ? "badge-pr" : "badge-review";
  return <span className={`badge ${kind}`}>{state}</span>;
}

export function PrStatusChip({
  state,
  isDraft,
  busy = false,
  onSetDraft,
}: {
  state: string | null;
  isDraft: boolean;
  busy?: boolean;
  onSetDraft: (draft: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (state !== "open") return <StatusPill state={state} isDraft={isDraft} />;
  const pick = (draft: boolean) => () => {
    setOpen(false);
    if (draft !== isDraft) onSetDraft(draft);
  };
  return (
    <span ref={ref} className="pr-status-chip">
      <button
        className="pr-status-chip-toggle"
        title="Switch between draft and open"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`badge ${isDraft ? "badge-draft" : "badge-open"}`}>
          {isDraft ? "draft" : "open"} <Icon name="chev" size={9} />
        </span>
      </button>
      {open && (
        <div className="btn-split-menu card" role="menu">
          <button role="menuitem" disabled={isDraft} onClick={pick(true)}>
            {isDraft ? "✓ " : ""}Draft
          </button>
          <button role="menuitem" disabled={!isDraft} onClick={pick(false)}>
            {!isDraft ? "✓ " : ""}Open (ready for review)
          </button>
        </div>
      )}
    </span>
  );
}

/** The CI chip. With `pr` it becomes a button opening the checks popover. */
export function CiBadge({ state, pr }: { state: string | null; pr?: PrRef }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  if (!state) return null;
  const kind = state === "success" ? "ok" : state === "failure" || state === "error" ? "bad" : "";
  const icon = kind === "ok" ? "check" : kind === "bad" ? "x" : "dot";
  const chip = (
    <span className={`chip ${kind}`.trim()} title={`CI: ${state}`}>
      <Icon name={icon} size={11} /> ci
    </span>
  );
  if (!pr) return chip;
  return (
    <>
      <button
        ref={btn}
        className="chip-button"
        title={`CI: ${state} — show checks`}
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(anchor ? null : (btn.current?.getBoundingClientRect() ?? null));
        }}
      >
        {chip}
      </button>
      {anchor && <CiChecksPopover pr={pr} anchor={anchor} onClose={() => setAnchor(null)} />}
    </>
  );
}

/** Mergeability (conflicts), distinct from CI: a PR can pass every check and
 *  still conflict with its base. Only ever flags the bad case — a mergeable
 *  PR gets no badge, same as a PR with no checks gets no CI badge. */
export function MergeableBadge({ mergeable }: { mergeable: string | null }) {
  if (mergeable !== "CONFLICTING") return null;
  return (
    <span className="chip bad" title="Merge conflicts">
      <Icon name="x" size={11} /> merge
    </span>
  );
}

/** Flags a head ref that's behind its base (`mergeStateStatus = BEHIND`):
 *  GitHub's "Update branch", or "Rebase stack" for a native stacked PR. */
export function MergeStateBadge({ state, stacked }: { state: string | null; stacked: boolean }) {
  if (state !== "BEHIND") return null;
  return (
    <span
      className="chip warn"
      title={stacked ? "Out of date with its base — rebase the stack" : "Out of date with its base — update the branch"}
    >
      <Icon name="branch" size={11} /> {stacked ? "rebase stack" : "update branch"}
    </span>
  );
}

/** Marks a PR that belongs to a native GitHub stack. Clickable when `onClick` is given. */
export function StackBadge({
  number,
  position,
  onClick,
}: {
  number: number | null;
  position: number | null;
  onClick?: () => void;
}) {
  if (number == null) return null;
  const label = `stack #${number}${position != null ? ` · ${position}` : ""}`;
  const title = `Part of GitHub stack #${number}${position != null ? ` (position ${position})` : ""}`;
  const content = (
    <>
      <Icon name="branch" size={11} /> {label}
    </>
  );
  if (!onClick) {
    return (
      <span className="chip" title={title}>
        {content}
      </span>
    );
  }
  return (
    <button type="button" className="chip-button" title={`${title} — filter to this stack`} onClick={onClick}>
      <span className="chip">{content}</span>
    </button>
  );
}

/** Only shown when GitHub auto-merge is enabled on the PR. */
export function AutoMergeBadge({ method, enabledBy }: { method: string | null | undefined; enabledBy?: string | null }) {
  if (!method) return null;
  const how = method.toLowerCase();
  return (
    <span
      className="chip accent"
      title={`Auto-merge enabled (${how})${enabledBy ? ` by ${enabledBy}` : ""} — merges once requirements pass`}
    >
      <Icon name="check" size={11} /> auto-merge
    </span>
  );
}

export function ReviewDecisionBadge({ decision }: { decision: string | null | undefined }) {
  if (decision === "APPROVED")
    return (
      <span className="chip ok" title="Approved">
        <Icon name="check" size={11} /> approved
      </span>
    );
  if (decision === "CHANGES_REQUESTED")
    return (
      <span className="chip bad" title="Changes requested">
        <Icon name="x" size={11} /> changes requested
      </span>
    );
  if (decision === "REVIEW_REQUIRED")
    return (
      <span className="chip" title="Review required">
        <Icon name="eye" size={11} /> review required
      </span>
    );
  return null;
}

export function CommentsBadge({ count, onClick }: { count: number | null; onClick?: () => void }) {
  if (!count) return null;
  const title = `${count} unresolved thread(s)`;
  const content = (
    <>
      <Icon name="comment" size={11} /> {count}
    </>
  );
  if (!onClick) {
    return (
      <span className="chip accent" title={title}>
        {content}
      </span>
    );
  }
  return (
    <button type="button" className="chip-button" title={`${title} — show conversations`} onClick={onClick}>
      <span className="chip accent">{content}</span>
    </button>
  );
}

export function ArtifactsBadge({ count, onClick }: { count: number | null | undefined; onClick?: () => void }) {
  if (!count) return null;
  const title = `${count} GitHub PR artifact${count === 1 ? "" : "s"}`;
  const content = (
    <>
      <Icon name="file" size={11} /> {count}
    </>
  );
  if (!onClick) {
    return (
      <span className="chip" title={title}>
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="chip-button"
      title={`${title}: open`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <span className="chip">{content}</span>
    </button>
  );
}
