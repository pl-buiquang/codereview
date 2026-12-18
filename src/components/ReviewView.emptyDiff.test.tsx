import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Comment, ReviewDetail } from "../lib/types";

const handlers: Record<string, (...args: unknown[]) => unknown> = {};
const ARRAY_RESULTS = new Set(["chatMessages", "listRepositories", "listReviews"]);
vi.mock("../lib/api", () => ({
  api: new Proxy(
    {},
    {
      get: (_t, key: string) =>
        handlers[key] ?? (() => Promise.resolve(ARRAY_RESULTS.has(key) ? [] : null)),
    },
  ),
  pickSavePath: () => Promise.resolve(null),
}));

import { ReviewView } from "./ReviewView";
import { useUIStore } from "../store";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,1 +1,1 @@
-const b = 2;
+const b = 3;
`;

function comment(over: Partial<Comment> & { id: number }): Comment {
  return {
    review_id: 7,
    file_path: "src/a.ts",
    subject_type: "line",
    origin: "diff",
    side: "RIGHT",
    line: 1,
    start_line: null,
    diff_hunk: null,
    body: `body ${over.id}`,
    parent_id: null,
    anchored_head_sha: "head",
    anchored_base_sha: null,
    github_comment_id: null,
    resolved_at: null,
    github_thread_root_id: null,
    tag: null,
    publish: null,
    publication_id: null,
    created_at: "now",
    updated_at: "now",
    ...over,
  };
}

function detail(comments: Comment[] = []): ReviewDetail {
  return {
    review: {
      id: 7,
      target_id: 1,
      body: "",
      event: null,
      status: "draft",
      base_sha: "base",
      head_sha: "head",
      published_at: null,
      github_review_id: null,
      last_exported_at: null,
      created_at: "now",
      updated_at: "now",
      sidebar_collapsed: true,
      chat_collapsed: true,
      pr_details_collapsed: false,
      left_panel_width: 248,
      right_panel_width: 360,
      routine_run_id: null,
    },
    target: {
      id: 1,
      repo_id: 1,
      kind: "local",
      github_pr_number: null,
      title: "feature",
      base_ref: "main",
      head_ref: "feature",
      three_dot: true,
      created_at: "now",
      source_target_id: null,
    },
    local_path: "/repo",
    remote_owner: null,
    remote_name: null,
    comments,
    viewed_files: [],
  } as unknown as ReviewDetail;
}

function renderReview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<ReviewView reviewId={7} />, { wrapper });
}

const moved = { moved: true, pinnedHeadSha: "head", liveHeadSha: "head2", liveBaseSha: "base2", newCommits: 1 };
const reanchor = { reanchored: 1, lost: 0, skippedNoChange: 0, relocated: 0 };

beforeEach(() => {
  useUIStore.setState({ activeTabId: "review-7" });
  for (const k of Object.keys(handlers)) delete handlers[k];
  handlers.getReview = vi.fn(() => Promise.resolve(detail([comment({ id: 1 })])));
  handlers.reviewDiff = vi.fn(() => Promise.resolve(""));
  handlers.refreshReview = vi.fn(() => Promise.resolve(moved));
  handlers.updateReviewPin = vi.fn(() => Promise.resolve({ moved: true, reanchor }));
});

describe("ReviewView auto update on empty diff", () => {
  it("moves a commented draft to the latest commits once when its diff is empty", async () => {
    renderReview();
    await waitFor(() => expect(handlers.updateReviewPin).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(handlers.updateReviewPin).toHaveBeenCalledTimes(1);
  });

  it("leaves a non-empty diff alone", async () => {
    handlers.reviewDiff = vi.fn(() => Promise.resolve(DIFF));
    renderReview();
    await waitFor(() => expect(handlers.refreshReview).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(handlers.updateReviewPin).not.toHaveBeenCalled();
  });

  it("leaves a published review alone", async () => {
    const d = detail([comment({ id: 1 })]);
    d.review.status = "published";
    handlers.getReview = vi.fn(() => Promise.resolve(d));
    renderReview();
    await waitFor(() => expect(handlers.refreshReview).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(handlers.updateReviewPin).not.toHaveBeenCalled();
  });

  it("leaves an empty diff alone when the branch has not moved", async () => {
    handlers.refreshReview = vi.fn(() => Promise.resolve({ ...moved, moved: false, liveHeadSha: "head" }));
    renderReview();
    await waitFor(() => expect(handlers.refreshReview).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(handlers.updateReviewPin).not.toHaveBeenCalled();
  });
});
