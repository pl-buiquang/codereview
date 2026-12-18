import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BoardCard } from "../lib/types";
import { boardCard, tagged } from "../test/boardCard";

vi.mock("../lib/api", () => ({ api: { routineRunList: () => Promise.resolve([]) } }));

import { BoardListView } from "./BoardListView";
import type { CardHandlers } from "./BoardCard";
import { useSettingsStore } from "../lib/settings";
import { useUIStore } from "../store";

const onOpenReview = vi.fn();
const onOpenGh = vi.fn();
const handlers = (): CardHandlers =>
  ({
    busy: false,
    reviewBusy: false,
    vscodeBusy: false,
    onOpenGh,
    onOpenRepo: vi.fn(),
    onDiscard: null,
    onLinkPr: null,
    onUnlink: null,
    onOpenReview,
    onOpenVscode: null,
    terminal: null,
    onAddMeta: vi.fn(),
    onDeleteMeta: vi.fn(),
    prActions: null,
  }) as CardHandlers;

function renderList(cards: BoardCard[], batch = vi.fn()) {
  renderListWith(cards, batch);
  return batch;
}

function renderListWith(cards: BoardCard[], batch = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <BoardListView
        cards={cards}
        loading={false}
        query=""
        onQueryChange={vi.fn()}
        badgeCards={new Set<string>()}
        tags={[]}
        needsActionCard={() => false}
        cardProps={handlers}
        onSelectionChange={batch}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ boardListGroup: "tag", boardListSort: "updated", boardListCollapsedGroups: [] });
});

describe("BoardListView", () => {
  it("has the card's buttons and is not clickable as a whole outside select mode", async () => {
    const { container } = renderListWith([boardCard({ title: "Alpha" })]);
    await userEvent.click(container.querySelector(".blc-facts")!);
    expect(onOpenReview).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Review/ }));
    expect(onOpenReview).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(onOpenGh).toHaveBeenCalledTimes(1);
  });

  it("reports null while select mode is off", () => {
    const batch = renderList([boardCard({ title: "Alpha" })]);
    expect(batch).toHaveBeenLastCalledWith(null);
  });

  it("reports an empty selection once select mode is on, and null after leaving it", async () => {
    const batch = renderList([boardCard({ title: "Alpha" })]);
    await userEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(batch).toHaveBeenLastCalledWith([]);
    await userEvent.keyboard("{Escape}");
    expect(batch).toHaveBeenLastCalledWith(null);
  });

  it("applies a restored selection, dropping cards no longer listed, and leaves select mode on null", () => {
    const a = boardCard({ title: "Alpha" });
    const b = boardCard({ title: "Beta" });
    const batch = renderList([a, b]);
    act(() => useUIStore.getState().requestBoardSelection([b.id, "gone"]));
    expect(batch).toHaveBeenLastCalledWith([b.id]);
    expect(useUIStore.getState().boardSelectionRequest).toBeNull();
    act(() => useUIStore.getState().requestBoardSelection(null));
    expect(batch).toHaveBeenLastCalledWith(null);
  });

  it("selects a card shown in two tag groups once, and batches it once", async () => {
    const both = boardCard({ title: "Both", meta: tagged("api", "ui") });
    const other = boardCard({ title: "Other", meta: tagged("api") });
    const batch = renderList([both, other]);
    expect(screen.getAllByText("Both")).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: "Select" }));
    const rows = document.querySelectorAll(".blc-facts");
    await userEvent.click(rows[2]);
    expect(onOpenReview).not.toHaveBeenCalled();
    const boxes = screen.getAllByRole("checkbox", { name: `Select ${both.repo}#${both.number}` }) as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);
    expect(screen.getByText("1 selected")).toBeTruthy();
    expect(batch).toHaveBeenLastCalledWith([both.id]);
  });

  it("selects a whole group from its header, counting unique cards", async () => {
    const both = boardCard({ title: "Both", meta: tagged("api", "ui") });
    const other = boardCard({ title: "Other", meta: tagged("api") });
    const batch = renderList([both, other]);
    await userEvent.click(screen.getByRole("button", { name: "Select" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all in api" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Select all in ui" }) as HTMLInputElement).checked).toBe(true);
    expect(batch).toHaveBeenLastCalledWith([both.id, other.id]);
  });

  it("hides a collapsed group's rows but keeps its count", async () => {
    renderList([boardCard({ title: "Alpha", meta: tagged("api") })]);
    const toggle = screen.getByRole("button", { name: /api/ });
    await userEvent.click(toggle);
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(within(toggle).getByText("1")).toBeTruthy();
  });
});
