import type { BoardCard } from "./types";

/** Stacks are scoped to a repo, so the repo is part of the key. */
export function stackKey(c: BoardCard): string | null {
  return c.stack_number != null ? `${c.repo}#${c.stack_number}` : null;
}
