import { useEffect, useMemo } from "react";
import type { BoardCard as BoardCardT } from "../lib/types";
import { useSettingsStore, type BoardListGroup, type BoardListSort } from "../lib/settings";
import { useSelection, type Selection } from "../lib/useSelection";
import { LIST_GROUP_LABEL, LIST_SORT_LABEL, groupCards, rowIds, sortCards, uniqueIds, type CardGroup } from "../lib/boardList";
import type { CardHandlers } from "./BoardCard";
import { BoardListCard } from "./BoardListCard";
import { RepoName } from "./RepoName";
import { SelectAllBox, SelectModeToggle } from "./SelectMode";
import { Icon } from "./icons";
import { useUIStore } from "../store";

export function BoardListView({
  cards,
  loading,
  query,
  onQueryChange,
  badgeCards,
  tags,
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
  /** Known metadata tags, offered when adding metadata. */
  tags: string[];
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
  const selectionRequest = useUIStore((s) => s.boardSelectionRequest);
  const clearSelectionRequest = useUIStore((s) => s.clearBoardSelectionRequest);
  useEffect(() => {
    if (!selectionRequest) return;
    clearSelectionRequest();
    if (selectionRequest.ids == null) {
      sel.setActive(false);
      return;
    }
    sel.clear();
    sel.setActive(true);
    const known = new Set(allIds);
    sel.setMany(selectionRequest.ids.filter((id) => known.has(id)), true);
  }, [selectionRequest]); // eslint-disable-line react-hooks/exhaustive-deps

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
        <div className="rev-selbar">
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
                <BoardListCard
                  key={`${g.key}:${card.id}`}
                  card={card}
                  handlers={cardProps(card)}
                  tags={tags}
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
