import type { BoardCard, BoardMeta } from "../lib/types";

let seq = 0;
export function boardCard(over: Partial<BoardCard>): BoardCard {
  seq += 1;
  return {
    id: `id${seq}`,
    type: "pr",
    repo: "acme/back",
    number: seq,
    url: "",
    title: `t${seq}`,
    author_login: "me",
    state: "open",
    is_draft: false,
    review_decision: null,
    has_reviews: false,
    head_ref: null,
    is_mine: true,
    pending_threads: null,
    updated_at: "2026-10-01T00:00:00Z",
    closed_at: null,
    tracked_at: "2026-09-01T00:00:00Z",
    discarded_at: null,
    archived_at: null,
    last_refreshed: null,
    ci_status: null,
    mergeable: null,
    merge_state_status: null,
    stack_number: null,
    stack_position: null,
    viewer_can_update_branch: false,
    auto_merge: null,
    reviewers: [],
    lane: "submitted",
    meta: [],
    inherited_meta: [],
    linked_issue_ids: [],
    linked_pr_ids: [],
    existing_review_id: null,
    ...over,
  };
}

export const tagged = (...tags: string[]): BoardMeta[] =>
  tags.map((tag, i) => ({ id: i, kind: "note", value: "", tag, label: null }) as unknown as BoardMeta);

