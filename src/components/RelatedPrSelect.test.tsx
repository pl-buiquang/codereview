import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BoardCard, BoardMeta } from "../lib/types";
import { RelatedPrSelect, relatedPrGroups } from "./RelatedPrSelect";
import { useUIStore } from "../store";
import { useSettingsStore } from "../lib/settings";

const boardList = vi.fn();
const createReviewForPr = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    boardList: (...args: unknown[]) => boardList(...args),
    createReviewForPr: (...args: unknown[]) => createReviewForPr(...args),
  },
}));

function note(tag: string, kind: BoardMeta["kind"] = "note"): BoardMeta {
  return { id: 0, card_id: "", kind, value: "n", tag, label: null, cwd: null, created_at: "now" };
}

function card(over: Partial<BoardCard> & { id: string; number: number }, tags: string[] = []): BoardCard {
  return {
    type: "pr",
    repo: "acme/widgets",
    url: "",
    title: `PR ${over.number}`,
    state: "open",
    is_draft: false,
    meta: tags.map((t) => note(t)),
    inherited_meta: [],
    ...over,
  } as BoardCard;
}

const self = card({ id: "a", number: 1 }, ["auth", "ui"]);
const cards = [
  self,
  card({ id: "b", number: 2 }, ["auth"]),
  card({ id: "c", number: 3, repo: "acme/api", is_draft: true }, ["auth", "ui"]),
  card({ id: "d", number: 4, state: "merged" }, ["auth"]),
  card({ id: "e", number: 5, state: "closed" }, ["ui"]),
  card({ id: "f", number: 6, type: "issue" }, ["ui"]),
  card({ id: "g", number: 7 }, ["other"]),
];

describe("relatedPrGroups", () => {
  it("groups the other open PRs by each shared tag", () => {
    const groups = relatedPrGroups(self, cards);
    expect(groups.map((g) => [g.tag, g.cards.map((c) => c.number)])).toEqual([
      ["auth", [3, 2]],
      ["ui", [3]],
    ]);
  });

  it("ignores the tags of links and files", () => {
    const linked = card({ id: "h", number: 8, meta: [note("auth", "link"), note("ui", "file")] });
    const other = card({ id: "i", number: 9, meta: [note("auth", "link")] });
    expect(relatedPrGroups(linked, [...cards, other])).toEqual([]);
    expect(relatedPrGroups(self, [...cards, other]).find((g) => g.tag === "auth")?.cards.map((c) => c.number)).toEqual([3, 2]);
  });

  it("is empty when the card has no tag", () => {
    expect(relatedPrGroups(card({ id: "z", number: 9 }), cards)).toEqual([]);
  });
});

describe("RelatedPrSelect", () => {
  beforeEach(() => {
    boardList.mockReset();
    createReviewForPr.mockReset();
  });

  function renderSelect(c: BoardCard = self) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <RelatedPrSelect reviewId={7} card={c} />
      </QueryClientProvider>,
    );
  }

  it("renders nothing without a related open PR", async () => {
    boardList.mockResolvedValue(cards);
    const { container } = renderSelect(card({ id: "g", number: 7 }, ["other"]));
    await waitFor(() => expect(boardList).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the picked PR's review", async () => {
    const replaceReview = vi.fn();
    useUIStore.setState({ replaceReview });
    useSettingsStore.setState({ relatedPrReplacesTab: true });
    boardList.mockResolvedValue(cards);
    createReviewForPr.mockResolvedValue({ id: 43 });
    renderSelect();
    const select = await screen.findByLabelText("Related PRs by tag");
    const auth = within(select).getByRole("group", { name: "auth" });
    expect(within(auth).getByRole("option", { name: "acme/api#3 PR 3 (draft)" })).toBeInTheDocument();
    expect(within(select).queryByText(/#4/)).not.toBeInTheDocument();
    await userEvent.setup().selectOptions(select, within(auth).getByRole("option", { name: "#2 PR 2" }));
    await waitFor(() => expect(createReviewForPr).toHaveBeenCalledWith("acme", "widgets", 2, expect.anything()));
    await waitFor(() => expect(replaceReview).toHaveBeenCalledWith(7, 43));
  });

  it("opens the picked PR in a new tab when the setting is off", async () => {
    const replaceReview = vi.fn();
    const openReview = vi.fn();
    useUIStore.setState({ replaceReview, openReview, tabs: [] });
    useSettingsStore.setState({ relatedPrReplacesTab: false, stackNavReplacesTab: true });
    boardList.mockResolvedValue(cards);
    createReviewForPr.mockResolvedValue({ id: 44 });
    renderSelect();
    const select = await screen.findByLabelText("Related PRs by tag");
    await userEvent.setup().selectOptions(select, within(select).getByRole("option", { name: "#2 PR 2" }));
    await waitFor(() => expect(openReview).toHaveBeenCalledWith(44));
    expect(replaceReview).not.toHaveBeenCalled();
  });
});
