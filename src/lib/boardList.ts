import type { BoardCard, BoardLane } from "./types";
import type { BoardListGroup, BoardListSort } from "./settings";
import { cardTags, prStatus, prStatusLabel } from "../components/BoardCard";

export const LANES: { key: BoardLane; label: string }[] = [
  { key: "backlog", label: "Backlog" },
  { key: "in_progress", label: "In progress" },
  { key: "submitted", label: "Submitted" },
  { key: "reviews", label: "Reviews" },
  { key: "done", label: "Done" },
];

export const STATUS_ORDER: Record<string, number> = {
  review_required: 0,
  changes_requested: 1,
  commented: 2,
  approved: 3,
  draft: 4,
  ready: 5,
};

export const LIST_SORT_LABEL: Record<BoardListSort, string> = {
  relevance: "Relevance",
  updated: "Last updated",
};

export const LIST_GROUP_LABEL: Record<BoardListGroup, string> = {
  none: "No grouping",
  author: "User",
  repo: "Repository",
  stack: "Stack",
  tag: "Tag",
  status: "PR status",
  lane: "Lane",
};

/** Stacks are scoped to a repo, so the repo is part of the key. */
export function stackKey(c: BoardCard): string | null {
  return c.stack_number != null ? `${c.repo}#${c.stack_number}` : null;
}

/** Case-insensitive match on the title or on `owner/repo#n`. */
export function matchesQuery(card: BoardCard, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return card.title.toLowerCase().includes(q) || `${card.repo}#${card.number}`.toLowerCase().includes(q);
}

const isClosed = (c: BoardCard) => c.lane === "done" || (c.state != null && c.state !== "open");

/** Relevance buckets: needs my action, then drafts, then open PRs by review status, then issues,
 *  then done / closed. Lower ranks first. */
export function relevanceRank(card: BoardCard, needsAction: boolean): number {
  if (isClosed(card)) return 400;
  if (needsAction) return 0;
  if (card.type === "pr" && card.is_draft) return 100;
  if (card.type === "pr") return 200 + (STATUS_ORDER[prStatus(card) ?? ""] ?? 99);
  return 300;
}

const byRecent = (a: BoardCard, b: BoardCard) => b.updated_at.localeCompare(a.updated_at);

export function sortCards(cards: BoardCard[], sort: BoardListSort, needsAction: (c: BoardCard) => boolean): BoardCard[] {
  if (sort === "updated") return [...cards].sort(byRecent);
  const rank = new Map(cards.map((c) => [c.id, relevanceRank(c, needsAction(c))]));
  return [...cards].sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || byRecent(a, b));
}

export interface CardGroup {
  /** Stable key, unique within one grouping. */
  key: string;
  label: string;
  rows: BoardCard[];
}

const NONE_KEY = "\u0000none";

/** Every group a card belongs to under `groupBy`. Only tags can put a card in several groups. */
function groupKeys(card: BoardCard, groupBy: BoardListGroup): string[] {
  switch (groupBy) {
    case "none":
      return ["all"];
    case "author":
      return [card.author_login ?? NONE_KEY];
    case "repo":
      return [card.repo];
    case "stack":
      return [stackKey(card) ?? NONE_KEY];
    case "tag": {
      const tags = cardTags(card);
      return tags.length > 0 ? tags : [NONE_KEY];
    }
    case "status":
      return [prStatus(card) ?? NONE_KEY];
    case "lane":
      return [card.lane ?? NONE_KEY];
  }
}

const NONE_LABEL: Record<BoardListGroup, string> = {
  none: "",
  author: "No author",
  repo: "",
  stack: "No stack",
  tag: "Untagged",
  status: "Issue",
  lane: "No lane",
};

function groupLabel(key: string, groupBy: BoardListGroup): string {
  if (key === NONE_KEY) return NONE_LABEL[groupBy];
  switch (groupBy) {
    case "none":
      return "All";
    case "status":
      return prStatusLabel(key);
    case "lane":
      return LANES.find((l) => l.key === key)?.label ?? key;
    default:
      return key;
  }
}

/** Groups in display order, each keeping the order of `sorted`. The "none" group (no author,
 *  no stack, untagged, issues…) always goes last. */
export function groupCards(sorted: BoardCard[], groupBy: BoardListGroup): CardGroup[] {
  const byKey = new Map<string, BoardCard[]>();
  for (const c of sorted) {
    for (const k of groupKeys(c, groupBy)) {
      const rows = byKey.get(k);
      if (rows) rows.push(c);
      else byKey.set(k, [c]);
    }
  }
  const order = (key: string): number => {
    if (groupBy === "lane") return LANES.findIndex((l) => l.key === key);
    if (groupBy === "status") return STATUS_ORDER[key] ?? 99;
    return 0;
  };
  const keys = [...byKey.keys()].sort((a, b) => {
    if (a === NONE_KEY || b === NONE_KEY) return a === NONE_KEY ? (b === NONE_KEY ? 0 : 1) : -1;
    if (groupBy === "tag") return byKey.get(b)!.length - byKey.get(a)!.length || a.localeCompare(b);
    return order(a) - order(b) || a.localeCompare(b, undefined, { sensitivity: "base" });
  });
  return keys.map((key) => ({ key, label: groupLabel(key, groupBy), rows: byKey.get(key)! }));
}

/** Card ids of every row across `groups`, in row order (repeats when a card is in several groups). */
export function rowIds(groups: CardGroup[]): string[] {
  return groups.flatMap((g) => g.rows.map((c) => c.id));
}

/** Distinct card ids across `groups`. */
export function uniqueIds(groups: CardGroup[]): string[] {
  return [...new Set(rowIds(groups))];
}
