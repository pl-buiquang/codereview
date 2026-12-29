import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Review, ReviewSummary, Target } from "../lib/types";

const listReviews = vi.fn();
const deleteReviews = vi.fn();
const findClosedPrReviews = vi.fn();
const confirmDialog = vi.fn();
const toastInfo = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    listReviews: (...a: unknown[]) => listReviews(...a),
    deleteReviews: (...a: unknown[]) => deleteReviews(...a),
    findClosedPrReviews: () => findClosedPrReviews(),
    deleteReview: vi.fn(),
    importReview: vi.fn(),
  },
  pickJsonFile: vi.fn(),
}));
vi.mock("../lib/confirm", () => ({ confirmDialog: (...a: unknown[]) => confirmDialog(...a) }));
vi.mock("../lib/toast", () => ({ toast: { info: (m: string) => toastInfo(m), error: vi.fn() } }));

import { ReviewsView } from "./ReviewsView";
import { useUIStore } from "../store";

const openReview = vi.fn();

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

function summary(id: number, over: { kind?: Target["kind"]; days?: number; repo?: string; status?: Review["status"] } = {}): ReviewSummary {
  const kind = over.kind ?? "local";
  return {
    review: {
      id,
      target_id: id,
      body: "",
      event: null,
      status: over.status ?? "draft",
      created_at: daysAgo(over.days ?? 1),
      updated_at: daysAgo(over.days ?? 1),
    } as Review,
    target: {
      id,
      repo_id: 1,
      kind,
      github_pr_number: kind === "github_pr" ? id : null,
      gh_pr_id: null,
      is_mine: null,
      title: `Review ${id}`,
      base_ref: "main",
      head_ref: `b${id}`,
      three_dot: true,
      created_at: daysAgo(over.days ?? 1),
      source_target_id: null,
    },
    repo_id: 1,
    repo_label: over.repo ?? "acme/widgets",
    repo_remote: null,
    comment_count: 0,
  };
}

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ReviewsView />
    </QueryClientProvider>,
  );
}

const enterSelect = () => userEvent.click(screen.getByRole("button", { name: "Select" }));
const row = (id: number) => screen.getByText(`Review ${id}`);
const box = (id: number) => screen.getByRole("checkbox", { name: `Select review Review ${id}` });

beforeEach(() => {
  vi.clearAllMocks();
  useUIStore.setState({ openReview });
  confirmDialog.mockResolvedValue(true);
  deleteReviews.mockImplementation((ids: number[]) => Promise.resolve(ids.length));
});

describe("ReviewsView batch clean up", () => {
  it("buckets reviews by last modified", async () => {
    listReviews.mockResolvedValue([summary(1, { days: 2 }), summary(2, { days: 40 }), summary(3, { days: 200 })]);
    renderView();
    await screen.findByText("Review 1");
    await userEvent.click(screen.getByRole("button", { name: /Older than 3 months/ }));
    expect(screen.queryByText("Review 1")).toBeNull();
    expect(screen.queryByText("Review 2")).toBeNull();
    expect(screen.getByText("Review 3")).toBeTruthy();
  });

  it("deletes only the selected rows that are still visible", async () => {
    listReviews.mockResolvedValue([
      summary(1, { days: 1 }),
      summary(2, { days: 2 }),
      summary(3, { days: 3, kind: "github_pr" }),
    ]);
    renderView();
    await screen.findByText("Review 1");
    await enterSelect();
    await userEvent.click(box(1));
    await userEvent.click(row(3));
    await userEvent.click(screen.getByRole("button", { name: /^Local/ }));
    await userEvent.click(screen.getByRole("button", { name: /Delete selected \(1\)/ }));
    await waitFor(() => expect(deleteReviews).toHaveBeenCalledWith([1]));
    expect(toastInfo).toHaveBeenCalledWith("Deleted 1 review");
  });

  it("selects a range with shift-click and all visible rows with select all", async () => {
    listReviews.mockResolvedValue([1, 2, 3, 4].map((id) => summary(id, { days: id })));
    renderView();
    await screen.findByText("Review 1");
    await enterSelect();
    await userEvent.click(box(1));
    const user = userEvent.setup();
    await user.keyboard("{Shift>}");
    await user.click(box(3));
    await user.keyboard("{/Shift}");
    expect((box(2) as HTMLInputElement).checked).toBe(true);
    expect((box(3) as HTMLInputElement).checked).toBe(true);
    expect((box(4) as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all visible reviews" }));
    expect(screen.getByRole("button", { name: /Delete selected \(4\)/ })).toBeTruthy();
  });

  it("opens on row click outside select mode, toggles inside it, and Esc leaves it", async () => {
    listReviews.mockResolvedValue([summary(1, { days: 1 })]);
    renderView();
    await screen.findByText("Review 1");
    expect(screen.queryByRole("checkbox", { name: "Select review Review 1" })).toBeNull();
    await userEvent.click(row(1));
    expect(openReview).toHaveBeenCalledWith(1);
    openReview.mockClear();
    await enterSelect();
    await userEvent.click(row(1));
    expect(openReview).not.toHaveBeenCalled();
    expect((box(1) as HTMLInputElement).checked).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("checkbox", { name: "Select review Review 1" })).toBeNull();
  });

  it("cleans up local reviews older than a month from the dropdown", async () => {
    listReviews.mockResolvedValue([
      summary(1, { days: 5 }),
      summary(2, { days: 45 }),
      summary(3, { days: 60, kind: "github_pr" }),
      summary(4, { days: 120 }),
    ]);
    renderView();
    await screen.findByText("Review 1");
    await userEvent.click(screen.getByRole("button", { name: "More clean up options" }));
    const menu = screen.getByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Local reviews older than 1 month" }));
    await waitFor(() => expect(deleteReviews).toHaveBeenCalledWith([2, 4]));
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(findClosedPrReviews).not.toHaveBeenCalled();
  });

  it("reports when no local review is older than a month", async () => {
    listReviews.mockResolvedValue([summary(1, { days: 5 }), summary(2, { days: 60, kind: "github_pr" })]);
    renderView();
    await screen.findByText("Review 1");
    await userEvent.click(screen.getByRole("button", { name: "More clean up options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Local reviews older than 1 month" }));
    await waitFor(() => expect(toastInfo).toHaveBeenCalledWith("No local reviews older than 1 month"));
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(deleteReviews).not.toHaveBeenCalled();
  });
});
