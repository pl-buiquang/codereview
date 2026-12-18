import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { BoardCard } from "../lib/types";
import { useSettingsStore } from "../lib/settings";
import { useOpenPrReview } from "./StackNav";

export interface RelatedGroup {
  tag: string;
  cards: BoardCard[];
}

export function noteTags(card: BoardCard): string[] {
  const tags = new Set<string>();
  for (const m of [...card.meta, ...card.inherited_meta]) {
    if (m.kind === "note" && m.tag) tags.add(m.tag);
  }
  return [...tags];
}

export function relatedPrGroups(card: BoardCard, cards: BoardCard[]): RelatedGroup[] {
  return noteTags(card)
    .sort((a, b) => a.localeCompare(b))
    .map((tag) => ({
      tag,
      cards: cards
        .filter((c) => c.type === "pr" && c.state === "open" && c.id !== card.id && noteTags(c).includes(tag))
        .sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number),
    }))
    .filter((g) => g.cards.length > 0);
}

function optionLabel(c: BoardCard, repo: string): string {
  return `${c.repo === repo ? "" : c.repo}#${c.number} ${c.title}${c.is_draft ? " (draft)" : ""}`;
}

export function RelatedPrSelect({ reviewId, card }: { reviewId: number; card: BoardCard }) {
  const boardQuery = useQuery({ queryKey: ["board"], queryFn: api.boardList });
  const groups = useMemo(() => relatedPrGroups(card, boardQuery.data ?? []), [card, boardQuery.data]);
  const open = useOpenPrReview(reviewId, useSettingsStore((s) => s.relatedPrReplacesTab));
  if (groups.length === 0) return null;
  const byId = new Map(groups.flatMap((g) => g.cards.map((c) => [c.id, c] as const)));
  return (
    <select
      className="select select-sm review-related-select"
      aria-label="Related PRs by tag"
      title="Open a PR whose notes share a tag with this one"
      value=""
      disabled={open.isPending}
      onChange={(e) => {
        const c = byId.get(e.target.value);
        if (!c) return;
        const [owner, name] = c.repo.split("/");
        open.mutate({ owner, name, number: c.number });
      }}
    >
      <option value="" disabled>
        Related
      </option>
      {groups.map((g) => (
        <optgroup key={g.tag} label={g.tag}>
          {g.cards.map((c) => (
            <option key={c.id} value={c.id}>
              {optionLabel(c, card.repo)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
