import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReviewDetail } from "../lib/types";

const routineRunGet = vi.fn();
const resumeClaudeSession = vi.fn((..._a: unknown[]) => Promise.resolve());
const listTargetReviews = vi.fn();
const updateReview = vi.fn((..._a: unknown[]) => Promise.resolve());
const approveMergeReview = vi.fn();
const toastError = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    routineRunGet: (...a: unknown[]) => routineRunGet(...a),
    resumeClaudeSession: (...a: unknown[]) => resumeClaudeSession(...a),
    listTargetReviews: (...a: unknown[]) => listTargetReviews(...a),
    updateReview: (...a: unknown[]) => updateReview(...a),
    approveMergeReview: (...a: unknown[]) => approveMergeReview(...a),
  },
}));
vi.mock("../lib/confirm", () => ({ confirmDialog: () => Promise.resolve(true) }));
vi.mock("../lib/toast", () => ({
  toast: { error: (m: string) => toastError(m), success: vi.fn(), info: vi.fn() },
}));

import { FixupReviewActions } from "./FixupReviewActions";

function detail(over: { routine_run_id?: number | null; source_target_id?: number | null } = {}): ReviewDetail {
  return {
    review: { id: 7, target_id: 2, body: "summary", status: "draft", routine_run_id: over.routine_run_id ?? null },
    target: { id: 2, kind: "local", base_ref: "origin/feat", head_ref: "feat", source_target_id: over.source_target_id ?? null },
    comments: [],
  } as unknown as ReviewDetail;
}

function renderActions(d: ReviewDetail) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FixupReviewActions detail={d} bodyRef={{ current: null }} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  listTargetReviews.mockResolvedValue([{ review: { id: 3 }, target: { title: "PR" }, repo_id: 1 }]);
  routineRunGet.mockResolvedValue({ id: 9, session_id: "s1", cwd: "/wt", harness: "claude" });
});

describe("FixupReviewActions", () => {
  it("renders nothing on an unlinked review", () => {
    const { container } = renderActions(detail());
    expect(container.textContent).toBe("");
  });

  it("offers Approve & merge only with a source PR, Resume only with a run", async () => {
    renderActions(detail({ source_target_id: 1 }));
    expect(screen.getByRole("button", { name: "Approve & merge" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume session" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Original PR review" })).toBeTruthy();
  });

  it("resumes the run's session in its cwd and harness", async () => {
    renderActions(detail({ routine_run_id: 9 }));
    const button = screen.getByRole("button", { name: "Resume session" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(button);
    await waitFor(() => expect(resumeClaudeSession).toHaveBeenCalled());
    const [session, cwd, , , , , harness] = resumeClaudeSession.mock.calls[0];
    expect([session, cwd, harness]).toEqual(["s1", "/wt", "claude"]);
  });

  it("saves the summary, pushes, and shows git's error when the push is rejected", async () => {
    approveMergeReview.mockRejectedValue("rejected: fetch first");
    renderActions(detail({ source_target_id: 1 }));
    await userEvent.click(screen.getByRole("button", { name: "Approve & merge" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(updateReview).toHaveBeenCalledWith(7, "summary", "approve");
    expect(approveMergeReview).toHaveBeenCalledWith(7);
    expect(toastError.mock.calls[0][0]).toContain("rejected: fetch first");
  });
});
