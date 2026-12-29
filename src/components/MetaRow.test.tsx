import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BoardCard, BoardMeta } from "../lib/types";
import { boardCard } from "../test/boardCard";

const boardList = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    boardList: () => boardList(),
    ghArtifactsSettings: () => Promise.resolve({ enabled: false }),
    openUrl: vi.fn(() => Promise.resolve()),
    openInDefaultApp: vi.fn(() => Promise.resolve()),
  },
}));
vi.mock("../lib/toast", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

import { MetaRow, metaReference } from "./BoardCard";

const meta = (over: Partial<BoardMeta>): BoardMeta => ({
  id: 42,
  card_id: "PR_1",
  kind: "note",
  value: "A long note that the row crops but the pane shows in full",
  tag: "plan",
  label: null,
  cwd: null,
  created_at: new Date().toISOString(),
  ...over,
});

function renderRow(m: BoardMeta, inherited: boolean, cards: BoardCard[] | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cards) qc.setQueryData(["board"], cards);
  return render(
    <QueryClientProvider client={qc}>
      <MetaRow meta={m} inherited={inherited} onDelete={() => {}} cardType="pr" cardRef="acme/widgets#7" />
    </QueryClientProvider>,
  );
}

describe("metaReference", () => {
  it("names the card and the cr command that lists it", () => {
    expect(metaReference(42, "acme/widgets#7")).toBe(
      "board metadata #42 on acme/widgets#7 (cr board meta list acme/widgets#7)",
    );
  });
  it("falls back to the bare id", () => {
    expect(metaReference(42, null)).toBe("board metadata #42");
  });
});

describe("MetaRow hover pane", () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    boardList.mockReset();
    writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  it("shows the full value with its actions on hover", async () => {
    renderRow(meta({}), false, []);
    await userEvent.hover(screen.getByText(/A long note/));
    const pane = await screen.findByRole("dialog", { name: "Metadata details" });
    expect(pane.textContent).toContain("A long note that the row crops but the pane shows in full");
    expect(pane.textContent).toContain("#42");
    expect(pane.querySelector('[title="Delete"]')).not.toBeNull();
  });

  it("copies the reference of the card owning an inherited item", async () => {
    const issue = boardCard({ id: "I_9", type: "issue", repo: "acme/widgets", number: 3 });
    renderRow(meta({ card_id: "I_9" }), true, [issue]);
    await userEvent.hover(screen.getByText(/A long note/));
    const pane = await screen.findByRole("dialog");
    await userEvent.click(pane.querySelector('[title^="Copy a reference"]') as HTMLElement);
    expect(writeText).toHaveBeenCalledWith("board metadata #42 on acme/widgets#3 (cr board meta list acme/widgets#3)");
  });

  it("falls back to the host card when the board has no row for it", async () => {
    boardList.mockResolvedValue([]);
    renderRow(meta({}), false, null);
    await userEvent.hover(screen.getByText(/A long note/));
    const pane = await screen.findByRole("dialog");
    await userEvent.click(pane.querySelector('[title^="Copy a reference"]') as HTMLElement);
    expect(writeText).toHaveBeenCalledWith("board metadata #42 on acme/widgets#7 (cr board meta list acme/widgets#7)");
  });
});
