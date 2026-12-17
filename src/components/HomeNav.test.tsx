import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const listRepositories = vi.fn();
const listClaudeSessions = vi.fn();
const boardList = vi.fn();
const listInbox = vi.fn();
const routineRunUnseen = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    listRepositories: () => listRepositories(),
    listClaudeSessions: () => listClaudeSessions(),
    boardList: () => boardList(),
    listInbox: () => listInbox(),
    routineRunUnseen: () => routineRunUnseen(),
    listConversations: () => Promise.resolve({ items: [], total: 0, facets: { unread: 0 } }),
  },
}));

import { HomeNav, visibleRepoCount } from "./HomeNav";
import { useUIStore } from "../store";
import { useSettingsStore } from "../lib/settings";

function renderNav(collapsed: boolean, onNavigate?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<HomeNav collapsed={collapsed} onNavigate={onNavigate} />, { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  useUIStore.setState({
    tabs: [{ id: "home", kind: "home" }],
    activeTabId: "home",
    homeSection: "inbox",
    homeRepoId: null,
    openRepoIds: [2],
    sidebarCollapsed: false,
  });
  listRepositories.mockResolvedValue([
    { id: 1, local_path: "/p/one", remote_owner: "acme", remote_name: "one" },
    { id: 2, local_path: "/p/two", remote_owner: "acme", remote_name: "two" },
  ]);
  listClaudeSessions.mockResolvedValue({ sessions: [], card_sessions: [] });
  boardList.mockResolvedValue([]);
  listInbox.mockResolvedValue([]);
  routineRunUnseen.mockResolvedValue([]);
});

describe("HomeNav", () => {
  it("lists only open repos and shows one on click", async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    renderNav(false, onNavigate);

    await user.click(await screen.findByText("two"));
    expect(screen.queryByText("one")).not.toBeInTheDocument();
    expect(useUIStore.getState().homeRepoId).toBe(2);
    expect(onNavigate).toHaveBeenCalled();
  });

  it("closes an open repo", async () => {
    const user = userEvent.setup();
    useUIStore.setState({ homeRepoId: 2 });
    renderNav(false);

    await user.click(await screen.findByLabelText("Close acme/two"));
    expect(useUIStore.getState().openRepoIds).toEqual([]);
    expect(useUIStore.getState().homeRepoId).toBeNull();
  });

  it("hides labels when collapsed but keeps tooltips", async () => {
    renderNav(true);

    expect(await screen.findByLabelText("acme/two")).toBeInTheDocument();
    expect(screen.queryByText("two")).not.toBeInTheDocument();
    expect(screen.queryByText("Inbox")).not.toBeInTheDocument();
    expect(screen.getByTitle("Inbox")).toBeInTheDocument();
  });

  it("shows the full repo name in a hover tooltip", async () => {
    const user = userEvent.setup();
    renderNav(false);

    await user.hover(await screen.findByText("two"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("acme/two");
    await user.unhover(screen.getByText("two"));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("toggles the collapsed flag", async () => {
    const user = userEvent.setup();
    renderNav(false);

    await user.click(screen.getByLabelText("Collapse sidebar"));
    expect(useUIStore.getState().sidebarCollapsed).toBe(true);
  });

  it("badges Sessions only for live sessions waiting for input", async () => {
    const base = { live: true, status: "busy", waiting_for: null, session_id: "abcdef123456", name: "fixer" };
    listClaudeSessions.mockResolvedValue({
      sessions: [
        base,
        { ...base, session_id: "s2", waiting_for: "input needed" },
        { ...base, session_id: "s3", live: false, waiting_for: "input needed" },
      ],
      card_sessions: [],
    });
    renderNav(false);

    expect(await screen.findByTitle(/Waiting for input/)).toHaveTextContent("1");
  });

  it("adds unseen routine runs to the Sessions badge", async () => {
    listClaudeSessions.mockResolvedValue({
      sessions: [{ live: true, status: "busy", waiting_for: "input needed", session_id: "s1", name: "fixer" }],
      card_sessions: [],
    });
    routineRunUnseen.mockResolvedValue([
      { id: 1, routine_name: "AI review", context_label: "acme/one#4", status: "ok" },
      { id: 2, routine_name: "Babysit", context_label: "acme/one#5", status: "error" },
    ]);
    renderNav(false);

    const badge = await screen.findByTitle(/Routine runs not seen yet/);
    expect(badge).toHaveTextContent("3");
    expect(badge.getAttribute("title")).toContain("AI review · acme/one#4: Done");
    expect(badge.getAttribute("title")).toContain("Waiting for input");
  });

  it("badges Inbox with the New items not viewed yet", async () => {
    listInbox.mockResolvedValue([
      { id: "viewed", viewed_at: "2026-01-01T00:00:00Z", reasons: [] },
      { id: "unviewed", viewed_at: null, reasons: [] },
    ]);
    renderNav(false);

    expect(await screen.findByTitle("1 new item, 0 unread conversations")).toHaveTextContent("1");
  });

  it("badges Board with the cards that need my action", async () => {
    boardList.mockResolvedValue([
      {
        id: "c1", type: "pr", repo: "acme/back", number: 1, title: "t", state: "open", is_draft: false,
        review_decision: "APPROVED", is_mine: true, updated_at: new Date().toISOString(), lane: "submitted",
        meta: [], linked_issue_ids: ["i"], linked_pr_ids: [], archived_at: null, discarded_at: null,
      },
    ]);
    renderNav(false);

    expect(await screen.findByTitle("1 card needs your action")).toHaveTextContent("1");
  });

  it("leaves snoozed cards and disabled kinds out of the Board badge", async () => {
    const base = {
      type: "pr", repo: "acme/back", title: "t", state: "open", is_draft: false, is_mine: true,
      updated_at: new Date().toISOString(), lane: "submitted", meta: [], linked_issue_ids: ["i"],
      linked_pr_ids: [], archived_at: null, discarded_at: null,
    };
    boardList.mockResolvedValue([
      { ...base, id: "snoozed", number: 1, review_decision: "APPROVED" },
      { ...base, id: "ci", number: 2, review_decision: null, ci_status: "FAILURE" },
      { ...base, id: "ready", number: 3, review_decision: "APPROVED" },
    ]);
    useSettingsStore.getState().snoozeCard("snoozed", Date.now() + 3_600_000);
    renderNav(false);

    // "ci" is off by default and "snoozed" is snoozed: only "ready" counts.
    expect(await screen.findByTitle("1 card needs your action")).toHaveTextContent("1");
  });
});

describe("visibleRepoCount", () => {
  it("shows every repo without a measured height", () => {
    expect(visibleRepoCount(5, null)).toBe(5);
  });

  it("shows every repo when they all fit", () => {
    expect(visibleRepoCount(3, 7 + 3 * 34)).toBe(3);
    expect(visibleRepoCount(2, 500)).toBe(2);
  });

  it("keeps one slot for the overflow button when they do not fit", () => {
    expect(visibleRepoCount(4, 7 + 3 * 34)).toBe(2);
    expect(visibleRepoCount(4, 0)).toBe(0);
  });
});

describe("HomeNav collapsed overflow", () => {
  const originalRO = globalThis.ResizeObserver;
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(7 + 2 * 34);
    listRepositories.mockResolvedValue([1, 2, 3, 4].map((id) => ({
      id, local_path: `/p/${id}`, remote_owner: "acme", remote_name: `r${id}`,
    })));
    useUIStore.setState({ openRepoIds: [1, 2, 3, 4], homeRepoId: 4 });
  });
  afterEach(() => {
    globalThis.ResizeObserver = originalRO;
    vi.restoreAllMocks();
  });

  it("moves repos that do not fit into a dropdown", async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    renderNav(true, onNavigate);

    expect(await screen.findByLabelText("acme/r1")).toBeInTheDocument();
    expect(screen.queryByLabelText("acme/r2")).not.toBeInTheDocument();
    const more = screen.getByTitle("3 more repositories");
    expect(more).toHaveTextContent("+3");
    expect(more).toHaveClass("active");

    await user.click(more);
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["acme/r2", "acme/r3", "acme/r4"]);
    await user.click(items[0]);
    expect(useUIStore.getState().homeRepoId).toBe(2);
    expect(onNavigate).toHaveBeenCalled();
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  });
});
