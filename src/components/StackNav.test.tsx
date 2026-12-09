import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StackNav } from "./StackNav";
import { useUIStore } from "../store";
import { useSettingsStore } from "../lib/settings";

const prStackNeighbors = vi.fn();
const createReviewForPr = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    prStackNeighbors: (...args: unknown[]) => prStackNeighbors(...args),
    createReviewForPr: (...args: unknown[]) => createReviewForPr(...args),
  },
}));

function renderNav() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StackNav reviewId={7} owner="acme" name="widgets" number={2} />
    </QueryClientProvider>,
  );
}

describe("StackNav", () => {
  beforeEach(() => {
    prStackNeighbors.mockReset();
    createReviewForPr.mockReset();
  });

  it("renders nothing outside a stack", async () => {
    prStackNeighbors.mockResolvedValue({ prev: null, next: null });
    const { container } = renderNav();
    await waitFor(() => expect(prStackNeighbors).toHaveBeenCalledWith("acme", "widgets", 2));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows only the side that has a neighbour", async () => {
    prStackNeighbors.mockResolvedValue({ prev: null, next: { number: 3, title: "top", isDraft: true } });
    renderNav();
    expect(await screen.findByTitle("Next in stack: #3 top (draft)")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Previous in stack/)).not.toBeInTheDocument();
  });

  it("replaces the current tab with the neighbour's review by default", async () => {
    const replaceReview = vi.fn();
    useUIStore.setState({ replaceReview });
    useSettingsStore.setState({ stackNavReplacesTab: true });
    prStackNeighbors.mockResolvedValue({ prev: null, next: { number: 3, title: "top", isDraft: false } });
    createReviewForPr.mockResolvedValue({ id: 43 });
    renderNav();
    await userEvent.setup().click(await screen.findByLabelText("Next in stack: #3"));
    await waitFor(() => expect(replaceReview).toHaveBeenCalledWith(7, 43));
  });

  it("switches to the neighbour's tab when it is already open", async () => {
    const replaceReview = vi.fn();
    const setActiveTab = vi.fn();
    useUIStore.setState({
      replaceReview,
      setActiveTab,
      tabs: [...useUIStore.getState().tabs, { id: "review-43", kind: "review", reviewId: 43 }],
    });
    useSettingsStore.setState({ stackNavReplacesTab: true });
    prStackNeighbors.mockResolvedValue({ prev: null, next: { number: 3, title: "top", isDraft: false } });
    createReviewForPr.mockResolvedValue({ id: 43 });
    renderNav();
    await userEvent.setup().click(await screen.findByLabelText("Next in stack: #3"));
    await waitFor(() => expect(setActiveTab).toHaveBeenCalledWith("review-43"));
    expect(replaceReview).not.toHaveBeenCalled();
    useUIStore.setState({ tabs: useUIStore.getState().tabs.filter((t) => t.id !== "review-43") });
  });

  it("opens the neighbour's review in a new tab when the setting is off", async () => {
    const openReview = vi.fn();
    useUIStore.setState({ openReview });
    useSettingsStore.setState({ stackNavReplacesTab: false });
    prStackNeighbors.mockResolvedValue({ prev: { number: 1, title: "base", isDraft: false }, next: null });
    createReviewForPr.mockResolvedValue({ id: 42 });
    renderNav();
    await userEvent.setup().click(await screen.findByLabelText("Previous in stack: #1"));
    await waitFor(() => expect(openReview).toHaveBeenCalledWith(42));
    expect(createReviewForPr).toHaveBeenCalledWith("acme", "widgets", 1, expect.any(Array));
  });
});
