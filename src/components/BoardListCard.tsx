import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { BoardCard as BoardCardT } from "../lib/types";
import { useSettingsStore } from "../lib/settings";
import { parseSnoozeOptions } from "../lib/snooze";
import { timeAgo } from "../lib/timeAgo";
import { cardContextKey, useActiveRoutineRuns } from "../lib/routines";
import { LANES } from "../lib/boardList";
import { useUIStore } from "../store";
import {
  AddMetaForm,
  confirmDiscardCard,
  copyCardLink,
  copyCardUrl,
  IssueActionsMenu,
  MetaRow,
  PrActionsMenu,
  prRef,
  prStatus,
  ReviewersRow,
  STATUS_BORDER_COLOR,
  visibleReviewers,
  type CardHandlers,
} from "./BoardCard";
import { AutoMergeBadge, CiBadge, CommentsBadge, MergeStateBadge, MergeableBadge, StackBadge, TypeBadge } from "./InboxBadges";
import { CardArtifactsBadge } from "./ArtifactControls";
import { RepoName } from "./RepoName";
import { SelectCell } from "./SelectMode";
import { RoutineLaunchModal } from "./routines/RoutineLaunchModal";
import { Icon } from "./icons";

const INTERACTIVE = "button, a, input, textarea, select, label, form, [role='menu'], [role='menuitem']";
const META_PREVIEW = 4;

/** One board card as a list row: the same content and actions as the kanban card, laid out wide.
 *  Only the title, links and buttons act; in select mode a click elsewhere on the row toggles it. */
export function BoardListCard({
  card,
  handlers,
  tags,
  badgeCounted,
  showLane,
  selecting,
  selected,
  onToggleSelect,
}: {
  card: BoardCardT;
  handlers: CardHandlers;
  tags: string[];
  badgeCounted: boolean;
  showLane: boolean;
  selecting: boolean;
  selected: boolean;
  onToggleSelect: (shift: boolean) => void;
}) {
  const { busy, reviewBusy, vscodeBusy, onOpenGh, onOpenRepo, onLinkPr, onUnlink, onOpenReview, onOpenVscode } = handlers;
  const { terminal, onAddMeta, onDeleteMeta, prActions, onFilterStack } = handlers;
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [linkInput, setLinkInput] = useState("");
  const [titleMenuOpen, setTitleMenuOpen] = useState(false);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const titleMenuRef = useRef<HTMLSpanElement>(null);
  const snoozeRef = useRef<HTMLSpanElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);

  const activeRuns = useActiveRoutineRuns().get(cardContextKey(card));
  const showRoutineRun = useUIStore((s) => s.showRoutineRun);
  const showConversations = useUIStore((s) => s.showConversations);
  const highlighted = useUIStore((s) => s.boardHighlightCardId === card.id);
  const clearBoardHighlight = useUIStore((s) => s.clearBoardHighlight);
  const commentAuthors = useSettingsStore((s) => s.boardCommentAuthors);
  const snoozeOptions = parseSnoozeOptions(useSettingsStore((s) => s.boardSnoozeOptions));
  const snoozedUntil = useSettingsStore((s) => s.boardSnoozes[card.id] ?? 0);
  const snoozeCard = useSettingsStore((s) => s.snoozeCard);
  const unsnoozeCard = useSettingsStore((s) => s.unsnoozeCard);
  const snoozed = snoozedUntil > Date.now();

  useEffect(() => {
    if (!highlighted) return;
    rowRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    const id = setTimeout(clearBoardHighlight, 2000);
    return () => clearTimeout(id);
  }, [highlighted, clearBoardHighlight]);

  useOutsideClose(titleMenuOpen, titleMenuRef, () => setTitleMenuOpen(false));
  useOutsideClose(snoozeMenuOpen, snoozeRef, () => setSnoozeMenuOpen(false));

  const allMeta = [...card.meta, ...card.inherited_meta];
  const inheritedIds = new Set(card.inherited_meta.map((m) => m.id));
  const shownMeta = metaExpanded ? allMeta : allMeta.slice(0, META_PREVIEW);
  const status = prStatus(card);
  const lane = LANES.find((l) => l.key === card.lane);
  const reviewers = card.type === "pr" ? visibleReviewers(card, commentAuthors) : [];
  const statusColor = status ? STATUS_BORDER_COLOR[status] : undefined;
  const discard = handlers.onDiscard
    ? async () => {
        if (await confirmDiscardCard(card)) handlers.onDiscard?.();
      }
    : null;
  const submitLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim() || !onLinkPr) return;
    onLinkPr(linkInput.trim());
    setLinkInput("");
  };
  const onRowClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!selecting) return;
    if (e.target instanceof Element && e.target.closest(INTERACTIVE)) return;
    onToggleSelect(e.shiftKey);
  };

  return (
    <div
      ref={rowRef}
      className={`card board-list-card${selecting ? " selecting" : ""}${selected ? " selected" : ""}${highlighted ? " board-card-highlight" : ""}`}
      style={statusColor ? { borderLeftColor: statusColor, borderLeftWidth: 3 } : undefined}
      onClick={onRowClick}
    >
      {selecting && <SelectCell checked={selected} label={`Select ${card.repo}#${card.number}`} onToggle={onToggleSelect} />}
      <div className="blc-body">
        <div className="blc-top">
          <TypeBadge type={card.type} />
          {badgeCounted && (
            <span className="blc-flame" title="Needs your action">
              <Icon name="flame" size={12} />
            </span>
          )}
          <span ref={titleMenuRef} className="blc-title-wrap">
            <button
              className="blc-title"
              onClick={onOpenGh}
              onContextMenu={(e) => {
                e.preventDefault();
                setTitleMenuOpen(true);
              }}
              title={`Open ${card.repo}#${card.number} on GitHub`}
            >
              {card.title} <span className="board-card-number">#{card.number}</span>
            </button>
            {titleMenuOpen && (
              <div className="btn-split-menu card" role="menu">
                <button
                  role="menuitem"
                  onClick={() => {
                    setTitleMenuOpen(false);
                    copyCardUrl(card.url);
                  }}
                >
                  Copy GitHub link
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setTitleMenuOpen(false);
                    copyCardLink(card);
                  }}
                >
                  Copy card link
                </button>
              </div>
            )}
          </span>
          <span className="cr-spacer" />
          <div className="blc-actions">
            {card.type === "pr" && (badgeCounted || snoozed) && (
              <span ref={snoozeRef} className="board-card-title-wrap">
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => (snoozed ? unsnoozeCard(card.id) : setSnoozeMenuOpen((o) => !o))}
                  title={
                    snoozed
                      ? `Snoozed until ${new Date(snoozedUntil).toLocaleString()} (left out of the sidebar badge). Click to unsnooze.`
                      : "Leave this card out of the sidebar Board badge for a while"
                  }
                >
                  {snoozed ? "Unsnooze" : "Snooze"}
                </button>
                {snoozeMenuOpen && (
                  <div className="btn-split-menu card" role="menu">
                    {snoozeOptions.map((o) => (
                      <button
                        key={o.label}
                        role="menuitem"
                        onClick={() => {
                          snoozeCard(card.id, Date.now() + o.ms);
                          setSnoozeMenuOpen(false);
                        }}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                )}
              </span>
            )}
            {onOpenVscode && (
              <button className="btn btn-sm" disabled={busy || vscodeBusy} onClick={onOpenVscode} title="Open in VSCode">
                <Icon name="code" size={13} /> VSCode
              </button>
            )}
            {onOpenReview && (
              <button
                className="btn btn-sm btn-primary"
                disabled={busy || reviewBusy}
                onClick={onOpenReview}
                title={card.existing_review_id != null ? "Resume review" : "Create review"}
              >
                <Icon name="review" size={13} /> Review
              </button>
            )}
          </div>
          <div className="blc-menu">
            {card.type === "pr" && prActions && (
              <PrActionsMenu card={card} actions={prActions} terminal={terminal} onRoutines={() => setRoutinesOpen(true)} onDiscard={discard} />
            )}
            {card.type === "issue" && (
              <IssueActionsMenu card={card} busy={busy} terminal={terminal} onRoutines={() => setRoutinesOpen(true)} onDiscard={discard} />
            )}
          </div>
        </div>

        <div className="blc-facts">
          {showLane && lane && <span className="badge">{lane.label}</span>}
          <button className="board-card-link board-card-repo" onClick={onOpenRepo} title="Open repository">
            <RepoName name={card.repo} />
          </button>
          {card.author_login && <span className="blc-author">{card.author_login}</span>}
          {card.type === "pr" && (
            <>
              <CiBadge state={card.ci_status ? card.ci_status.toLowerCase() : null} pr={prRef(card)} />
              <MergeableBadge mergeable={card.mergeable} />
              <StackBadge number={card.stack_number} position={card.stack_position} onClick={onFilterStack} />
              <MergeStateBadge state={card.merge_state_status} stacked={card.stack_number != null} />
              <AutoMergeBadge method={card.auto_merge} />
              <CommentsBadge count={card.pending_threads} onClick={() => showConversations(card.id)} />
              <CardArtifactsBadge card={card} />
            </>
          )}
          {reviewers.length > 0 && <ReviewersRow reviewers={reviewers} />}
          <span className="cr-spacer" />
          {activeRuns && activeRuns.length > 0 && (
            <button
              className="badge routine-badge"
              title={activeRuns.map((r) => `${r.routine_name}: ${r.status}`).join("\n")}
              onClick={() => showRoutineRun(activeRuns[0].id)}
            >
              ⚙ {activeRuns.length === 1 ? activeRuns[0].routine_name : `${activeRuns.length} routines`}
            </button>
          )}
          <span className="faint" title={`Last updated ${card.updated_at}`}>
            {timeAgo(card.updated_at)}
          </span>
        </div>

        <div className="blc-meta">
          {adding ? (
            <AddMetaForm tags={tags} onAdd={onAddMeta} onClose={() => setAdding(false)} />
          ) : (
            <button className="btn btn-sm btn-ghost blc-meta-add" onClick={() => setAdding(true)}>
              <Icon name="plus" size={12} /> Metadata
            </button>
          )}
          {shownMeta.map((m) => (
            <MetaRow key={m.id} meta={m} inherited={inheritedIds.has(m.id)} onDelete={() => onDeleteMeta(m.id)}
              cardType={card.type}
              cardRef={`${card.repo}#${card.number}`}
            />
          ))}
          {allMeta.length > META_PREVIEW && (
            <button className="btn btn-sm btn-ghost" onClick={() => setMetaExpanded((v) => !v)}>
              {metaExpanded ? "Show fewer" : `Show ${allMeta.length - META_PREVIEW} more`}
            </button>
          )}
          {card.linked_pr_ids.map((prId) => (
            <span key={prId} className="chip">
              linked PR
              {onUnlink && (
                <button className="btn-icon" title="Unlink" onClick={() => onUnlink(prId)}>
                  <Icon name="x" size={10} />
                </button>
              )}
            </span>
          ))}
          {card.type === "issue" && onLinkPr && (
            <form className="board-link-form blc-link-form" onSubmit={submitLink}>
              <input
                className="input input-sm"
                placeholder="Link a PR: URL or owner/repo#n"
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
              />
              <button type="submit" className="btn btn-sm">
                Link
              </button>
            </form>
          )}
        </div>
      </div>

      {routinesOpen && (
        <RoutineLaunchModal kind={card.type} id={card.id} title={`${card.repo}#${card.number}`} onClose={() => setRoutinesOpen(false)} />
      )}
    </div>
  );
}

function useOutsideClose(open: boolean, ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, ref, close]);
}
