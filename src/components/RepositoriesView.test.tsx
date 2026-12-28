import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// Mock the API/dialog layer used by the home panel.
const listRepositories = vi.fn();
const addRepository = vi.fn();
const removeRepository = vi.fn();
const linkLocalPath = vi.fn();
const autoLinkRepos = vi.fn();
const addRepositoryTag = vi.fn();
const removeRepositoryTag = vi.fn();
const pickFolder = vi.fn();
const setRepositoriesWatch = vi.fn();
const syncNow = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    listRepositories: () => listRepositories(),
    addRepository: (p: string) => addRepository(p),
    removeRepository: (id: number) => removeRepository(id),
    linkLocalPath: (id: number, p: string) => linkLocalPath(id, p),
    autoLinkRepos: (paths: string[]) => autoLinkRepos(paths),
    addRepositoryTag: (id: number, t: string) => addRepositoryTag(id, t),
    removeRepositoryTag: (id: number, t: string) => removeRepositoryTag(id, t),
    setRepositoriesWatch: (ids: number[], on: boolean) => setRepositoriesWatch(ids, on),
    syncNow: (...a: unknown[]) => syncNow(...a),
  },
  pickFolder: () => pickFolder(),
}));

// The remove flow now uses the in-app confirm dialog instead of window.confirm.
const confirmDialog = vi.fn();
vi.mock("../lib/confirm", () => ({ confirmDialog: (...a: unknown[]) => confirmDialog(...a) }));

import { RepositoriesView } from "./RepositoriesView";
import { useUIStore } from "../store";
import type { Repository } from "../lib/types";

const repo = (over: Partial<Repository> = {}): Repository => ({
  id: 1,
  local_path: "/home/me/projects/widget",
  remote_owner: null,
  remote_name: null,
  default_branch: "main",
  added_at: "2026-01-01",
  friendly_name: null,
  registered_at: "2026-01-01",
  watch_open_prs: false,
  tags: [],
  ...over,
});

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<RepositoriesView />, { wrapper });
}

beforeEach(() => {
  vi.clearAllMocks();
  useUIStore.setState({
    tabs: [{ id: "home", kind: "home" }],
    activeTabId: "home",
    homeRepoId: null,
    openRepoIds: [],
  });
  listRepositories.mockResolvedValue([]);
  setRepositoriesWatch.mockResolvedValue(undefined);
  syncNow.mockResolvedValue({});
});

describe("RepositoriesView", () => {
  it("shows the empty state when there are no repos", async () => {
    renderHome();
    expect(await screen.findByText(/No repositories yet/i)).toBeInTheDocument();
  });

  it("renders owner/name when a remote is known, else the folder name", async () => {
    listRepositories.mockResolvedValue([
      repo({ id: 1, remote_owner: "acme", remote_name: "widget" }),
      repo({ id: 2, local_path: "/home/me/localonly", remote_owner: null, remote_name: null }),
    ]);
    renderHome();

    expect(await screen.findByText("acme/widget")).toBeInTheDocument();
    expect(screen.getByText("localonly")).toBeInTheDocument();
  });

  it("watches a repo from its row without opening it, and only repos with a remote", async () => {
    const user = userEvent.setup();
    listRepositories.mockResolvedValue([
      repo({ id: 1, remote_owner: "acme", remote_name: "widget" }),
      repo({ id: 2, local_path: "/home/me/localonly" }),
    ]);
    renderHome();

    const toggles = await screen.findAllByRole("switch");
    expect(toggles).toHaveLength(1);
    await user.click(screen.getByRole("switch", { name: /Watch open PRs of acme\/widget/ }));
    await waitFor(() => expect(setRepositoriesWatch).toHaveBeenCalledWith([1], true));
    await waitFor(() => expect(syncNow).toHaveBeenCalledWith("inbox", "forced", []));
    expect(useUIStore.getState().homeRepoId).toBeNull();
  });

  it("watches every listed unwatched repo at once", async () => {
    const user = userEvent.setup();
    listRepositories.mockResolvedValue([
      repo({ id: 1, remote_owner: "acme", remote_name: "widget" }),
      repo({ id: 2, local_path: "/home/me/gadget", remote_owner: "acme", remote_name: "gadget", watch_open_prs: true }),
      repo({ id: 3, local_path: "/home/me/gizmo", remote_owner: "acme", remote_name: "gizmo" }),
    ]);
    renderHome();

    await user.click(await screen.findByRole("button", { name: /Watch all/ }));
    await waitFor(() => expect(setRepositoriesWatch).toHaveBeenCalledWith([1, 3], true));
    await user.click(screen.getByRole("button", { name: /Unwatch all/ }));
    await waitFor(() => expect(setRepositoriesWatch).toHaveBeenCalledWith([2], false));
  });

  it("opens the repo inside the home tab on click", async () => {
    const user = userEvent.setup();
    listRepositories.mockResolvedValue([repo({ id: 7, remote_owner: "a", remote_name: "b" })]);
    renderHome();

    await user.click(await screen.findByText("a/b"));
    const s = useUIStore.getState();
    expect(s.activeTabId).toBe("home");
    expect(s.homeRepoId).toBe(7);
    expect(s.openRepoIds).toEqual([7]);
  });

  it("adds a repo via the folder picker and opens it", async () => {
    const user = userEvent.setup();
    pickFolder.mockResolvedValue("/new/repo/path");
    addRepository.mockResolvedValue(repo({ id: 99 }));
    renderHome();

    await user.click(await screen.findByRole("button", { name: /Add repo/i }));

    await waitFor(() => expect(addRepository).toHaveBeenCalledWith("/new/repo/path"));
    await waitFor(() => expect(useUIStore.getState().homeRepoId).toBe(99));
  });

  it("does not call addRepository when the folder picker is cancelled", async () => {
    const user = userEvent.setup();
    pickFolder.mockResolvedValue(null);
    renderHome();

    await user.click(await screen.findByRole("button", { name: /Add repo/i }));
    await waitFor(() => expect(pickFolder).toHaveBeenCalled());
    expect(addRepository).not.toHaveBeenCalled();
  });

  it("removes a repo after the user confirms", async () => {
    const user = userEvent.setup();
    confirmDialog.mockResolvedValue(true);
    removeRepository.mockResolvedValue(undefined);
    listRepositories.mockResolvedValue([repo({ id: 5, remote_owner: "a", remote_name: "b" })]);
    renderHome();

    await screen.findByText("a/b");
    await user.click(screen.getByTitle("Remove repository"));

    await waitFor(() => expect(removeRepository).toHaveBeenCalledWith(5));
  });

  it("does not remove when the user cancels the confirm dialog", async () => {
    const user = userEvent.setup();
    confirmDialog.mockResolvedValue(false);
    listRepositories.mockResolvedValue([repo({ id: 5, remote_owner: "a", remote_name: "b" })]);
    renderHome();

    await screen.findByText("a/b");
    await user.click(screen.getByTitle("Remove repository"));
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(removeRepository).not.toHaveBeenCalled();
  });

  it("filters repos by name as the user types", async () => {
    const user = userEvent.setup();
    listRepositories.mockResolvedValue([
      repo({ id: 1, remote_owner: "acme", remote_name: "widget" }),
      repo({ id: 2, remote_owner: "acme", remote_name: "gadget", friendly_name: "Shiny" }),
    ]);
    renderHome();

    await screen.findByText("acme/widget");
    const search = screen.getByRole("searchbox", { name: /Search repositories/i });

    await user.type(search, "WID");
    expect(screen.getByText("acme/widget")).toBeInTheDocument();
    expect(screen.queryByText("Shiny")).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "shiny");
    expect(screen.getByText("Shiny")).toBeInTheDocument();
    expect(screen.queryByText("acme/widget")).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "nope");
    expect(screen.getByText(/No repositories match/i)).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByText("acme/widget")).toBeInTheDocument();
    expect(screen.getByText("Shiny")).toBeInTheDocument();
  });

  describe("filters and tags", () => {
    const seed = () =>
      listRepositories.mockResolvedValue([
        repo({ id: 1, remote_owner: "acme", remote_name: "widget", tags: ["work"] }),
        repo({ id: 2, remote_owner: "other", remote_name: "thing", tags: [] }),
        repo({ id: 3, local_path: "/home/me/localonly", tags: ["work", "misc"] }),
      ]);

    it("filters by organization, including repos with none", async () => {
      const user = userEvent.setup();
      seed();
      renderHome();
      await screen.findByText("acme/widget");

      await user.click(screen.getByRole("button", { name: /No organization/ }));
      expect(screen.queryByText("acme/widget")).not.toBeInTheDocument();
      expect(screen.getByText("localonly")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /^acme/ }));
      expect(screen.getByText("acme/widget")).toBeInTheDocument();
      expect(screen.queryByText("other/thing")).not.toBeInTheDocument();
    });

    it("filters by tag and by untagged", async () => {
      const user = userEvent.setup();
      seed();
      renderHome();
      await screen.findByText("acme/widget");

      await user.click(screen.getByRole("button", { name: /Untagged/ }));
      expect(screen.getByText("other/thing")).toBeInTheDocument();
      expect(screen.queryByText("acme/widget")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /Untagged/ }));
      await user.click(screen.getByPlaceholderText("Filter by tag…"));
      await user.click(await screen.findByRole("option", { name: /misc/ }));
      expect(screen.getByText("localonly")).toBeInTheDocument();
      expect(screen.queryByText("acme/widget")).not.toBeInTheDocument();
    });

    it("adds a tag from the row without opening the repo", async () => {
      const user = userEvent.setup();
      seed();
      addRepositoryTag.mockResolvedValue(repo({ id: 2 }));
      renderHome();
      await screen.findByText("other/thing");

      await user.click(screen.getAllByTitle("Add a tag")[1]);
      await user.type(screen.getByLabelText(/Add tag to other\/thing/), "infra{Enter}");

      await waitFor(() => expect(addRepositoryTag).toHaveBeenCalledWith(2, "infra"));
      expect(useUIStore.getState().homeRepoId).toBeNull();
    });

    it("removes a tag with its x button", async () => {
      const user = userEvent.setup();
      seed();
      removeRepositoryTag.mockResolvedValue(repo({ id: 3 }));
      renderHome();
      await screen.findByText("acme/widget");

      await user.click(screen.getAllByTitle("Remove tag misc")[0]);
      await waitFor(() => expect(removeRepositoryTag).toHaveBeenCalledWith(3, "misc"));
    });
  });
});
