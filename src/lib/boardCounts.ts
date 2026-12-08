import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { buildDigest, type ActionKind } from "./boardDigest";
import { useSettingsStore } from "./settings";

/** The cards that match at least one enabled action kind, snoozed or not, with the enabled kinds they match.
 *  These are the cards the sidebar badge can count, so the only ones worth a Snooze button. */
export function useBoardBadgeCards(): Map<string, ActionKind[]> {
  const board = useQuery({ queryKey: ["board"], queryFn: api.boardList });
  const kinds = useSettingsStore((s) => s.boardBadgeKinds);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return useMemo(
    () =>
      new Map(
        buildDigest(board.data ?? [], new Date(now))
          .actionable.map((a): [string, ActionKind[]] => [a.cardId, a.kinds.filter((k) => kinds[k])])
          .filter(([, enabled]) => enabled.length > 0),
      ),
    [board.data, kinds, now],
  );
}

/** Cards in the badge set that aren't snoozed, for the sidebar badge. Re-evaluated every minute so a snooze
 *  lapses on its own. */
export function useBoardActionCount(): number {
  const cards = useBoardBadgeCards();
  const snoozes = useSettingsStore((s) => s.boardSnoozes);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return useMemo(() => [...cards.keys()].filter((id) => !((snoozes[id] ?? 0) > now)).length, [cards, snoozes, now]);
}
