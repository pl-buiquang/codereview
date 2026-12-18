import { api } from "./api";
import { confirmDialog } from "./confirm";
import { toast } from "./toast";
import type { BoardCard } from "./types";
import { canEnableAutoMerge, rerunCiDisabledReason, updateBranchDisabledReason } from "../components/BoardCard";

export interface BatchItem {
  label: string;
  cards: BoardCard[];
  fn: (c: BoardCard) => Promise<unknown>;
}

const ref = (c: BoardCard) => `${c.repo}#${c.number}`;

/** The batch PR actions, each with the open PRs among `cards` it applies to. */
export function batchItemsFor(cards: BoardCard[]): BatchItem[] {
  const prs = cards.filter((c) => c.type === "pr" && c.state === "open");
  return [
    {
      label: "Update branch",
      cards: prs.filter((c) => updateBranchDisabledReason(c) == null),
      fn: (c) => api.boardPrUpdateBranch(c.id, false),
    },
    { label: "Enable auto-merge", cards: prs.filter(canEnableAutoMerge), fn: (c) => api.boardPrSetAutoMerge(c.id, true) },
    { label: "Squash merge now", cards: prs.filter(canEnableAutoMerge), fn: (c) => api.boardPrSquashMerge(c.id) },
    {
      label: "Re-run failed jobs",
      cards: prs.filter((c) => rerunCiDisabledReason(c) == null),
      fn: (c) => api.boardPrRerunCi(c.id, true),
    },
    {
      label: "Re-run all jobs",
      cards: prs.filter((c) => rerunCiDisabledReason(c) == null),
      fn: (c) => api.boardPrRerunCi(c.id, false),
    },
  ];
}

/** Confirm, then run `fn` on each card in turn and report the failures in one toast. */
export async function runBoardBatch(
  cards: BoardCard[],
  fn: (c: BoardCard) => Promise<unknown>,
  label: string,
  scope: string,
  scopeCount: number,
): Promise<void> {
  if (cards.length === 0) return;
  const ok = await confirmDialog({
    title: label,
    message: `${label} on ${cards.length} of ${scopeCount} ${scope}?\n\n${cards.map(ref).join("\n")}`,
    confirmLabel: label,
  });
  if (!ok) return;
  const failures: string[] = [];
  for (const c of cards) {
    try {
      await fn(c);
    } catch (e) {
      failures.push(`${ref(c)} — ${String(e)}`);
    }
  }
  const done = cards.length - failures.length;
  if (failures.length === 0) toast.success(`${label}: ${done}/${cards.length}`);
  else toast.error(`${label}: ${done}/${cards.length} · ${failures.length} failed:\n${failures.join("\n")}`);
}
