import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StackNav } from "./StackNav";
import { useUIStore } from "../store";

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
      <StackNav owner="acme" name="widgets" number={2} />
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

  it("opens the neighbour's review", async () => {
    const openReview = vi.fn();
    useUIStore.setState({ openReview });
    prStackNeighbors.mockResolvedValue({ prev: { number: 1, title: "base", isDraft: false }, next: null });
    createReviewForPr.mockResolvedValue({ id: 42 });
    renderNav();
    await userEvent.setup().click(await screen.findByLabelText("Previous in stack: #1"));
    await waitFor(() => expect(openReview).toHaveBeenCalledWith(42));
    expect(createReviewForPr).toHaveBeenCalledWith("acme", "widgets", 1, expect.any(Array));
  });
});
