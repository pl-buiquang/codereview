import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FileHistoryEntry } from "../lib/types";

const fileHistory = vi.fn();
vi.mock("../lib/api", () => ({
  api: { fileHistory: (args: unknown) => fileHistory(args), openUrl: vi.fn() },
}));

import { FileHistoryList } from "./FileHistoryList";
import { HISTORY_PAGE_SIZE } from "../lib/blame";

function entry(i: number, path = "src/a.ts"): FileHistoryEntry {
  return {
    commit: {
      sha: String(i).padStart(40, "0"),
      parents: [],
      subject: `commit ${i}`,
      body_preview: "",
      author_name: "Ann",
      author_email: "ann@example.com",
      author_time: 1_700_000_000 - i,
      committer_time: 1_700_000_000 - i,
    },
    path,
    pr_number: i === 1 ? 12 : null,
  };
}

function renderList(onOpenVersion = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FileHistoryList
        repo={{ repoId: 1, owner: "acme", name: "widgets" }}
        sha={entry(0).commit.sha}
        path="src/a.ts"
        onOpenVersion={onOpenVersion}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return onOpenVersion;
}

describe("FileHistoryList", () => {
  it("opens a version with its per-commit path", async () => {
    fileHistory.mockResolvedValueOnce([entry(0), entry(1, "src/old.ts")]);
    const user = userEvent.setup();
    const onOpen = renderList();
    await user.click(await screen.findByText("commit 1"));
    expect(onOpen).toHaveBeenCalledWith({ sha: entry(1).commit.sha, path: "src/old.ts", summary: "commit 1" });
    expect(screen.getByRole("button", { name: "#12" })).toBeInTheDocument();
  });

  it("loads the next page", async () => {
    fileHistory.mockReset();
    fileHistory.mockResolvedValueOnce(Array.from({ length: HISTORY_PAGE_SIZE }, (_, i) => entry(i)));
    fileHistory.mockResolvedValueOnce([entry(HISTORY_PAGE_SIZE)]);
    const user = userEvent.setup();
    renderList();
    await user.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText(`commit ${HISTORY_PAGE_SIZE}`)).toBeInTheDocument();
    expect(fileHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ skip: HISTORY_PAGE_SIZE, limit: HISTORY_PAGE_SIZE }),
    );
  });
});
