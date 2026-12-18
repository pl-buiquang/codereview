import { useEffect, useMemo, useState, type MouseEvent } from "react";
import type { BoardCard as BoardCardT } from "../lib/types";
import { useSettingsStore, type BoardListGroup, type BoardListSort } from "../lib/settings";
import { useUIStore } from "../store";
import { timeAgo } from "../lib/timeAgo";
import { cardContextKey, useActiveRoutineRuns } from "../lib/routines";
import { useSelection, type Selection } from "../lib/useSelection";
import { LANES, LIST_GROUP_LABEL, LIST_SORT_LABEL, groupCards, rowIds, sortCards, uniqueIds, type CardGroup } from "../lib/boardList";
import {
  cardTags,
  confirmDiscardCard,
  IssueActionsMenu,
  PrActionsMenu,
  prRef,
  prStatus,
  prStatusLabel,
  type CardHandlers,
} from "./BoardCard";
import { CiBadge, StackBadge, TypeBadge } from "./InboxBadges";
import { RepoName } from "./RepoName";
import { SelectAllBox, SelectCell, SelectModeToggle } from "./SelectMode";
import { RoutineLaunchModal } from "./routines/RoutineLaunchModal";
import { Icon } from "./icons";

const stop = (e: MouseEvent) => e.stopPropagation();

export function BoardListView({
  cards,
  loading,
  query,
  onQueryChange,
  badgeCards,
  needsActionCard,
  cardProps,
  onSelectionChange,
}: {
  /** Cards matching the rail filters, the query and the Done switch. */
  cards: BoardCardT[];
  loading: boolean;
  query: string;
  onQueryChange: (q: string) => void;
  badgeCards: { has: (id: string) => boolean };
  needsActionCard: (c: BoardCardT) => boolean;
  cardProps: (c: BoardCardT) => CardHandlers;
  /** Called with the selected card ids (unique, in row order) whenever the selection changes,
   *  or with null while select mode is off. */
  onSelectionChange: (ids: string[] | null) => void;
}) {
  const sort = useSettingsStore((s) => s.boardListSort);
  const setSort = useSettingsStore((s) => s.setBoardListSort);
  const groupBy = useSettingsStore((s) => s.boardListGroup);
  const setGroupBy = useSettingsStore((s) => s.setBoardListGroup);
  const includeDone = useSettingsStore((s) => s.boardListIncludeDone);
  const setIncludeDone = useSettingsStore((s) => s.setBoardListIncludeDone);
  const collapsed = useSettingsStore((s) => s.boardListCollapsedGroups);
  const toggleCollapsed = useSettingsStore((s) => s.toggleBoardListGroupCollapsed);

  const groups = useMemo(() => groupCards(sortCards(cards, sort, needsActionCard), groupBy), [cards, sort, groupBy, needsActionCard]);
  const collapseKey = (g: CardGroup) => `${groupBy}:${g.key}`;
  const isCollapsed = (g: CardGroup) => groupBy !== "none" && collapsed.includes(collapseKey(g));
  const expanded = useMemo(() => groups.filter((g) => !isCollapsed(g)), [groups, collapsed, groupBy]);
  const shownRowIds = useMemo(() => rowIds(expanded), [expanded]);
  const allIds = useMemo(() => uniqueIds(groups), [groups]);
  const sel = useSelection(shownRowIds, allIds);

  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const selectedCards = allIds.filter((id) => sel.selected.has(id)).map((id) => byId.get(id)!);
  const allSelected = allIds.length > 0 && selectedCards.length === allIds.length;
  const selectionKey = selectedCards.map((c) => c.id).join(",");
  useEffect(() => {
    onSelectionChange(sel.active ? (selectionKey ? selectionKey.split(",") : []) : null);
  }, [sel.active, selectionKey]);
  useEffect(() => () => onSelectionChange(null), []);

  let rowIndex = 0;
  return (
    <div className="board-list">
      <div className="board-list-toolbar">
        <input
          className="input board-list-search"
          type="search"
          placeholder="Search title or owner/repo#n…"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
        />
        <label className="sort-control">
          Sort
          <select className="sort-select" value={sort} onChange={(e) => setSort(e.target.value as BoardListSort)}>
            {(Object.keys(LIST_SORT_LABEL) as BoardListSort[]).map((k) => (
              <option key={k} value={k}>
                {LIST_SORT_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="sort-control">
          Group
          <select className="sort-select" value={groupBy} onChange={(e) => setGroupBy(e.target.value as BoardListGroup)}>
            {(Object.keys(LIST_GROUP_LABEL) as BoardListGroup[]).map((k) => (
              <option key={k} value={k}>
                {LIST_GROUP_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="sort-control board-list-done">
          <input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} />
          Include Done
        </label>
        <span className="cr-spacer" />
        <span className="muted">
          {allIds.length} card{allIds.length === 1 ? "" : "s"}
        </span>
        <SelectModeToggle active={sel.active} onChange={sel.setActive} />
      </div>

      {sel.active && allIds.length > 0 && (
        <div className="rev-selbar board-list-selbar">
          <label className="rev-selbar-all">
            <SelectAllBox
              label="Select all listed cards"
              checked={allSelected}
              indeterminate={selectedCards.length > 0 && !allSelected}
              onToggle={() => sel.setMany(allIds, !allSelected)}
            />
            {selectedCards.length > 0 ? `${selectedCards.length} selected` : "Select all"}
          </label>
          {selectedCards.length > 0 && (
            <button className="btn btn-sm btn-ghost" onClick={sel.clear}>
              Clear
            </button>
          )}
        </div>
      )}

      <div className="board-list-body">
        {loading && <p className="muted">Loading…</p>}
        {!loading && allIds.length === 0 && <p className="muted">No cards match.</p>}
        {groups.map((g) => {
          const folded = isCollapsed(g);
          const rows = folded ? [] : g.rows;
          const start = rowIndex;
          rowIndex += rows.length;
          return (
            <section key={g.key} className="board-list-group">
              {groupBy !== "none" && (
                <GroupHeader group={g} groupBy={groupBy} folded={folded} sel={sel} onToggleFold={() => toggleCollapsed(collapseKey(g))} />
              )}
              {rows.map((card, i) => (
                <BoardListRow
                  key={`${g.key}:${card.id}`}
                  card={card}
                  handlers={cardProps(card)}
                  badgeCounted={badgeCards.has(card.id)}
                  showLane={groupBy !== "lane"}
                  selecting={sel.active}
                  selected={sel.isSelected(card.id)}
                  onToggleSelect={(shift) => sel.toggleRow(start + i, shift)}
                />
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function GroupHeader({
  group,
  groupBy,
  folded,
  sel,
  onToggleFold,
}: {
  group: CardGroup;
  groupBy: BoardListGroup;
  folded: boolean;
  sel: Selection<string>;
  onToggleFold: () => void;
}) {
  const ids = group.rows.map((c) => c.id);
  const n = ids.filter((id) => sel.selected.has(id)).length;
  const label =
    groupBy === "repo" ? (
      <RepoName className="ident" name={group.label} />
    ) : groupBy === "stack" && group.label.includes("#") ? (
      <>
        <RepoName className="ident" name={group.label.slice(0, group.label.lastIndexOf("#"))} /> stack #
        {group.label.slice(group.label.lastIndexOf("#") + 1)}
      </>
    ) : (
      group.label
    );
  return (
    <div className="board-list-group-head">
      {sel.active && (
        <SelectAllBox
          label={`Select all in ${group.label}`}
          checked={n > 0 && n === ids.length}
          indeterminate={n > 0 && n < ids.length}
          onToggle={() => sel.setMany(ids, n !== ids.length)}
        />
      )}
      <button className="board-list-group-toggle" onClick={onToggleFold} aria-expanded={!folded}>
        <Icon name="chev" size={12} style={{ transform: folded ? "rotate(-90deg)" : undefined }} />
        <span className="board-list-group-label">{label}</span>
        <span className="n">{group.rows.length}</span>
      </button>
    </div>
  );
}

function BoardListRow({
  card,
  handlers,
  badgeCounted,
  showLane,
  selecting,
  selected,
  onToggleSelect,
}: {
  card: BoardCardT;
  handlers: CardHandlers;
  badgeCounted: boolean;
  showLane: boolean;
  selecting: boolean;
  selected: boolean;
  onToggleSelect: (shift: boolean) => void;
}) {
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const activeRuns = useActiveRoutineRuns().get(cardContextKey(card));
  const showRoutineRun = useUIStore((s) => s.showRoutineRun);
  const status = prStatus(card);
  const tags = cardTags(card);
  const lane = LANES.find((l) => l.key === card.lane);
  const open = () => (handlers.onOpenReview ?? handlers.onOpenGh)();
  const discard = handlers.onDiscard
    ? async () => {
        if (await confirmDiscardCard(card)) handlers.onDiscard?.();
      }
    : null;

  return (
    <div
      className={`card board-row${selecting ? " selecting" : ""}${selected ? " selected" : ""}`}
      onClick={(e) => (selecting ? onToggleSelect(e.shiftKey) : open())}
    >
      {selecting && <SelectCell checked={selected} label={`Select ${card.repo}#${card.number}`} onToggle={onToggleSelect} />}
      <div className="board-row-main">
        <div className="board-row-line">
          <TypeBadge type={card.type} />
          {badgeCounted && (
            <span className="board-row-flame" title="Needs your action">
              <Icon name="flame" size={12} />
            </span>
          )}
          <span className="board-row-title">{card.title}</span>
          <span className="board-card-number">
            <RepoName name={card.repo} />#{card.number}
          </span>
        </div>
        <div className="board-row-line board-row-meta">
          {card.author_login && <span className="board-row-author">{card.author_login}</span>}
          {status && <span className={`badge${status === "draft" ? " badge-draft" : ""}`}>{prStatusLabel(status)}</span>}
          {card.type === "pr" && (
            <span onClick={stop}>
              <CiBadge state={card.ci_status ? card.ci_status.toLowerCase() : null} pr={prRef(card)} />
            </span>
          )}
          {card.stack_number != null && (
            <span onClick={stop}>
              <StackBadge number={card.stack_number} position={card.stack_position} onClick={handlers.onFilterStack} />
            </span>
          )}
          {showLane && lane && <span className="badge">{lane.label}</span>}
          {tags.map((t) => (
            <span key={t} className="badge board-row-tag">
              {t}
            </span>
          ))}
          {activeRuns && activeRuns.length > 0 && (
            <button
              className="badge routine-badge"
              title={activeRuns.map((r) => `${r.routine_name}: ${r.status}`).join("\n")}
              onClick={(e) => {
                e.stopPropagation();
                showRoutineRun(activeRuns[0].id);
              }}
            >
              ⚙ {activeRuns.length === 1 ? activeRuns[0].routine_name : `${activeRuns.length} routines`}
            </button>
          )}
          <span className="cr-spacer" />
          <span className="faint" title={`Last updated ${card.updated_at}`}>
            {timeAgo(card.updated_at)}
          </span>
        </div>
      </div>
      <span className="board-row-menu" onClick={stop}>
        {card.type === "pr" && handlers.prActions && (
          <PrActionsMenu
            card={card}
            actions={handlers.prActions}
            terminal={handlers.terminal}
            onRoutines={() => setRoutinesOpen(true)}
            onDiscard={discard}
          />
        )}
        {card.type === "issue" && (
          <IssueActionsMenu
            card={card}
            busy={handlers.busy}
            terminal={handlers.terminal}
            onRoutines={() => setRoutinesOpen(true)}
            onDiscard={discard}
          />
        )}
        {routinesOpen && (
          <RoutineLaunchModal
            kind={card.type}
            id={card.id}
            title={`${card.repo}#${card.number}`}
            onClose={() => setRoutinesOpen(false)}
          />
        )}
      </span>
    </div>
  );
}
