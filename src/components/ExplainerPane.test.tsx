import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const explainerStatus = vi.fn();
const explainerRun = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    explainerStatus: (...a: unknown[]) => explainerStatus(...a),
    explainerRun: (...a: unknown[]) => explainerRun(...a),
    openInDefaultApp: vi.fn(() => Promise.resolve()),
  },
}));

import { ExplainerPane } from "./ExplainerPane";

function mount(blocked: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ExplainerPane reviewId={4} blocked={blocked} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

describe("ExplainerPane", () => {
  beforeEach(() => {
    explainerStatus.mockReset();
    explainerRun.mockReset().mockResolvedValue(undefined);
  });

  it("frames the page and flags it outdated once the PR moved", async () => {
    explainerStatus.mockResolvedValue({
      state: "stale",
      generated_at: "2026-12-14T10:00:00+00:00",
      path: "/h/.codereview/explainers/pr/acme/widgets/3.html",
      rel: "pr/acme/widgets/3.html",
    });
    mount();
    const frame = await screen.findByTitle("PR explainer");
    expect(frame.getAttribute("src")).toBe(
      "crexp://localhost/pr/acme/widgets/3.html?v=2026-12-14T10%3A00%3A00%2B00%3A00",
    );
    expect(screen.getByText(/earlier head of this PR/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(explainerRun).toHaveBeenCalledWith(4);
  });

  it("offers Generate when there is no page, unless runs are blocked", async () => {
    explainerStatus.mockResolvedValue({ state: "none", generated_at: null, path: null, rel: null });
    mount("AI is off");
    const generate = await screen.findByRole("button", { name: "Generate" });
    expect((generate as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTitle("PR explainer")).toBeNull();
  });
});
