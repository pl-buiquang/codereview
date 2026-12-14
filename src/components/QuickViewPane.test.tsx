import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const quickPrDiff = vi.fn();
const mirrorPrMeta = vi.fn();
const prMeta = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    quickPrDiff: (...a: unknown[]) => quickPrDiff(...a),
    mirrorPrMeta: (...a: unknown[]) => mirrorPrMeta(...a),
    prMeta: (...a: unknown[]) => prMeta(...a),
  },
}));

import { QuickViewPane } from "./QuickViewPane";
import type { InboxItem } from "../lib/types";

const DIFF = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-old
+new
`;

const item = { id: "PR_1", type: "pr", number: 7, repo: "acme/widget", title: "Add widgets", author_login: "octocat" } as InboxItem;

function setup(over: { viewerLogin?: string | null; meta?: object } = {}) {
  mirrorPrMeta.mockResolvedValue({
    state: "OPEN",
    isDraft: false,
    autoMerge: null,
    author: { login: "octocat", avatarUrl: null },
    reviewRequests: [],
    reviews: [],
    base: null,
    labels: [],
    checks: [],
    body: "Widget body",
    bodyImages: {},
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    mergeable: "MERGEABLE",
    ...over.meta,
  });
  const props = {
    item,
    viewerLogin: over.viewerLogin ?? "me",
    onClose: vi.fn(),
    onOpenReview: vi.fn(),
    onApprove: vi.fn(),
    onApproveAndMerge: vi.fn(),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <QuickViewPane {...props} />
    </QueryClientProvider>,
  );
  return props;
}

beforeEach(() => {
  quickPrDiff.mockReset().mockResolvedValue(DIFF);
  mirrorPrMeta.mockReset();
  prMeta.mockReset().mockReturnValue(new Promise(() => {}));
});

describe("QuickViewPane", () => {
  it("closes on Esc and on a backdrop click", async () => {
    const props = setup();
    await userEvent.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(document.querySelector(".quick-view-backdrop")!);
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it("fires the header actions", async () => {
    const props = setup();
    const merge = await screen.findByRole("button", { name: /Approve & merge/ });
    await waitFor(() => expect(merge).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await userEvent.click(merge);
    await userEvent.click(screen.getByRole("button", { name: "Open review" }));
    expect(props.onApprove).toHaveBeenCalled();
    expect(props.onApproveAndMerge).toHaveBeenCalledWith(false);
    expect(props.onOpenReview).toHaveBeenCalled();
  });

  it("hides the approve buttons on your own PR", async () => {
    setup({ viewerLogin: "octocat" });
    await screen.findByRole("button", { name: "Open review" });
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("disables Approve & merge on a draft", async () => {
    setup({ meta: { isDraft: true } });
    const merge = await screen.findByRole("button", { name: /Approve & merge/ });
    await waitFor(() => expect(merge).toHaveAttribute("title", "Draft PRs can't be merged"));
    expect(merge).toBeDisabled();
  });

  it("shows the error when the diff fails", async () => {
    quickPrDiff.mockRejectedValue("too large");
    setup();
    expect(await screen.findByText(/Could not load the diff/)).toBeInTheDocument();
  });

  it("collapses and expands a file card from its header chevron", async () => {
    setup();
    const header = await screen.findByRole("button", { name: /a\.txt/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("new")).toBeInTheDocument();
    await userEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("new")).not.toBeInTheDocument();
    await userEvent.click(header);
    expect(screen.getByText("new")).toBeInTheDocument();
  });

  it("expands to a full view with a file tree and collapses back", async () => {
    setup();
    await screen.findByRole("button", { name: /a\.txt/ });
    const pane = document.querySelector(".file-view-pane")!;
    expect(pane).not.toHaveClass("quick-view-expanded");
    expect(screen.queryByRole("navigation", { name: "Files" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Expand to full view" }));
    expect(pane).toHaveClass("quick-view-expanded");
    expect(within(screen.getByRole("navigation", { name: "Files" })).getByTitle("a.txt")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Collapse to side pane" }));
    expect(pane).not.toHaveClass("quick-view-expanded");
  });

  it("shows the PR details by default and toggles them from the chevron and Space", async () => {
    setup();
    await screen.findByRole("button", { name: /a\.txt/ });
    expect(await screen.findByText("Widget body")).toBeVisible();
    expect(prMeta).toHaveBeenCalledWith("acme", "widget", 7);

    const toggle = screen.getByRole("button", { name: "Hide PR details" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggle);
    expect(screen.getByText("Widget body")).not.toBeVisible();
    expect(screen.getByRole("button", { name: "Show PR details" })).toHaveAttribute("aria-expanded", "false");

    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard(" ");
    expect(screen.getByText("Widget body")).toBeVisible();
    await userEvent.keyboard(" ");
    expect(screen.getByText("Widget body")).not.toBeVisible();
  });
});
