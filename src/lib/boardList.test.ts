import { describe, expect, it } from "vitest";
import { boardCard as card, tagged } from "../test/boardCard";
import { groupCards, matchesQuery, rowIds, sortCards, uniqueIds } from "./boardList";

describe("matchesQuery", () => {
  const c = card({ title: "Fix Login redirect", repo: "acme/front", number: 42 });
  it("matches title and owner/repo#n, case-insensitively", () => {
    expect(matchesQuery(c, "login")).toBe(true);
    expect(matchesQuery(c, "#42")).toBe(true);
    expect(matchesQuery(c, "ACME/front")).toBe(true);
    expect(matchesQuery(c, "  ")).toBe(true);
    expect(matchesQuery(c, "back")).toBe(false);
  });
});

describe("sortCards", () => {
  it("ranks needs-action, drafts, open PRs by status, issues, then done", () => {
    const done = card({ lane: "done", updated_at: "2026-10-09T00:00:00Z" });
    const issue = card({ type: "issue", updated_at: "2026-10-08T00:00:00Z" });
    const approved = card({ review_decision: "APPROVED", updated_at: "2026-10-07T00:00:00Z" });
    const required = card({ review_decision: "REVIEW_REQUIRED", updated_at: "2026-10-02T00:00:00Z" });
    const draft = card({ is_draft: true });
    const urgent = card({ updated_at: "2026-09-01T00:00:00Z" });
    const sorted = sortCards([done, issue, approved, required, draft, urgent], "relevance", (c) => c.id === urgent.id);
    expect(sorted.map((c) => c.id)).toEqual([urgent, draft, required, approved, issue, done].map((c) => c.id));
  });

  it("breaks ties and sorts by last updated, newest first", () => {
    const old = card({ updated_at: "2026-01-01T00:00:00Z" });
    const fresh = card({ updated_at: "2026-12-01T00:00:00Z" });
    expect(sortCards([old, fresh], "relevance", () => false).map((c) => c.id)).toEqual([fresh.id, old.id]);
    expect(sortCards([old, fresh], "updated", () => false).map((c) => c.id)).toEqual([fresh.id, old.id]);
  });
});

describe("groupCards", () => {
  it("puts a multi-tag card in every tag group, untagged last, and dedups ids", () => {
    const both = card({ meta: tagged("api", "ui") });
    const api = card({ meta: tagged("api") });
    const none = card({});
    const groups = groupCards([both, api, none], "tag");
    expect(groups.map((g) => [g.label, g.rows.map((c) => c.id)])).toEqual([
      ["api", [both.id, api.id]],
      ["ui", [both.id]],
      ["Untagged", [none.id]],
    ]);
    expect(rowIds(groups)).toHaveLength(4);
    expect(uniqueIds(groups)).toEqual([both.id, api.id, none.id]);
  });

  it("orders lanes and statuses by the board order, issues last", () => {
    const lanes = groupCards([card({ lane: "done" }), card({ lane: "backlog" }), card({ lane: "reviews" })], "lane");
    expect(lanes.map((g) => g.label)).toEqual(["Backlog", "Reviews", "Done"]);
    const statuses = groupCards(
      [card({ type: "issue" }), card({ review_decision: "APPROVED" }), card({ review_decision: "REVIEW_REQUIRED" })],
      "status",
    );
    expect(statuses.map((g) => g.label)).toEqual(["review required", "approved", "Issue"]);
  });

  it("groups stacks by repo-scoped key with a trailing No stack group", () => {
    const groups = groupCards([card({}), card({ stack_number: 3, repo: "acme/front" })], "stack");
    expect(groups.map((g) => g.label)).toEqual(["acme/front#3", "No stack"]);
  });

  it("keeps the sort order inside a group", () => {
    const a = card({ repo: "b/x" });
    const b = card({ repo: "a/y" });
    const c = card({ repo: "b/x" });
    const groups = groupCards([c, a, b], "repo");
    expect(groups.map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
      ["a/y", [b.id]],
      ["b/x", [c.id, a.id]],
    ]);
  });
});
