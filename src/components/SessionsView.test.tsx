import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CardSession, AgentSession, HostSessions, RemoteSession, SessionsSnapshot } from "../lib/types";

const listClaudeSessions = vi.fn();
const focusClaudeSession = vi.fn();
const resumeClaudeSession = vi.fn();
const generateLiveSessionSummary = vi.fn();
const routineRunList = vi.fn();
const routineRunUnseen = vi.fn();
const routineRunMarkSeen = vi.fn();
const listRemoteSessions = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    listClaudeSessions: (d: number, dir: string) => listClaudeSessions(d, dir),
    focusClaudeSession: (id: string) => focusClaudeSession(id),
    resumeClaudeSession: (...args: unknown[]) => resumeClaudeSession(...args),
    generateLiveSessionSummary: (id: string, fork: boolean) => generateLiveSessionSummary(id, fork),
    routineRunList: (filter: unknown) => routineRunList(filter),
    routineRunUnseen: () => routineRunUnseen(),
    routineRunMarkSeen: (id: number | null) => routineRunMarkSeen(id),
    listRemoteSessions: () => listRemoteSessions(),
  },
}));

import { CacheChip, SessionsView, matchesSessionSearch, resumeCommand, tildePath } from "./SessionsView";
import { sshAttachCommand } from "../lib/remoteSessions";
import { useUIStore } from "../store";
import { useSettingsStore } from "../lib/settings";

const session = (over: Partial<AgentSession> = {}): AgentSession => ({
  harness: "claude",
  session_id: "s1",
  pid: 1,
  live: true,
  status: "idle",
  kind: "interactive",
  attached: false,
  job_id: null,
  waiting_for: null,
  agent_view: null,
  name: "live one",
  cwd: "/Users/me/projects/app",
  git_branch: "feat/x",
  repo: "org/app",
  tmux: { session: "0", window: "@1", pane: "%1", label: "0:2" },
  tty: null,
  updated_at: Date.now(),
  focus: "ready",
  summaries: [],
  original_name: null,
  ...over,
});

const snapshot = (sessions: AgentSession[], card_sessions: CardSession[] = []): SessionsSnapshot => ({
  sessions,
  card_sessions,
});

function renderView() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SessionsView />
    </QueryClientProvider>,
  );
}

describe("SessionsView", () => {
  beforeEach(() => {
    useSettingsStore.setState({ aiEnabled: true, showDesktopSessions: false });
    vi.clearAllMocks();
    focusClaudeSession.mockResolvedValue(undefined);
    resumeClaudeSession.mockResolvedValue(undefined);
    routineRunList.mockResolvedValue([]);
    listRemoteSessions.mockResolvedValue([]);
    localStorage.clear();
    listClaudeSessions.mockResolvedValue(snapshot([
      session(),
      session({ session_id: "s2", name: "detached one", focus: "detached" }),
      session({ session_id: "bg123456789", name: "bg one", kind: "bg", job_id: "job12345", tmux: null, focus: "background" }),
      session({ session_id: "w1", name: "waiting one", waiting_for: "input needed" }),
      session({
        session_id: "av1",
        name: "via view",
        kind: "bg",
        job_id: "view1234",
        tmux: null,
        focus: "background",
        agent_view: { pid: 9, cwd: "/Users/me/projects", filter_cwd: null, tmux: { session: "0", window: "@1", pane: "%0", label: "0:1" }, tty: "/dev/ttys003", focus: "ready" },
      }),
      session({ session_id: "s3", name: "old one", live: false, pid: null, tmux: null, focus: "not_live" }),
    ], [{ card_id: "c1", repo: "org/app", number: 42, session_id: "s1" }]));
  });

  it("lists live and history sessions, focuses ready ones, disables detached", async () => {
    renderView();
    await screen.findByText("live one");
    expect(screen.getByText("old one")).toBeInTheDocument();
    expect(screen.getAllByText("~/projects/app", { exact: false })).toHaveLength(6);

    const focusButtons = screen.getAllByRole("button", { name: /Focus/ });
    expect(focusButtons).toHaveLength(3);
    expect(focusButtons[1]).toBeDisabled();
    await userEvent.click(focusButtons[0]);
    await waitFor(() => expect(focusClaudeSession).toHaveBeenCalledWith("s1"));
    expect(screen.getByRole("button", { name: "Copy resume command" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Copy attach/ })[0]).toHaveAttribute(
      "title",
      expect.stringContaining("claude attach job12345"),
    );
    expect(screen.getByText("input needed")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Copy attach/ })).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: /Agent view/ }));
    await waitFor(() => expect(focusClaudeSession).toHaveBeenCalledWith("av1"));
    expect(screen.getAllByRole("button", { name: "Stop" })[0]).toHaveAttribute("title", "claude stop job12345");
  });

  it("resumes a history session in a new terminal", async () => {
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    await waitFor(() =>
      expect(resumeClaudeSession).toHaveBeenCalledWith("s3", "/Users/me/projects/app", "org/app", "iterm2", "current", "codereview", "claude"),
    );
  });

  it("card chip jumps to the board card", async () => {
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: "app#42" }));
    const s = useUIStore.getState();
    expect(s.homeSection).toBe("board");
    expect(s.boardHighlightCardId).toBe("c1");
  });

  it("expands a history session's summaries; the original name is a tooltip", async () => {
    listClaudeSessions.mockResolvedValue(snapshot([
      session({
        session_id: "h1",
        name: "Add summaries",
        original_name: "look at the notes",
        live: false,
        pid: null,
        tmux: null,
        focus: "not_live",
        summaries: [
          {
            date: "2026-10-16 11:00",
            title: "Add summaries",
            body: "## Goal\nSecond run",
            generated: false,
            cost: {
              total_usd: 5.93,
              main_usd: 4.73,
              subagents_usd: 1.2,
              subagents: 8,
              by_agent_type: {},
              by_model: { "claude-opus-5-5": { msgs: 34, usd: 2.67, in: 66, out: 24868, cache_read: 1, cache_write: 1 } },
              unpriced_msgs: 0,
            },
            path: "/Users/me/notes/summaries/h1.md",
          },
          { date: "2026-10-16 10:00", title: null, body: "## Goal\nFirst run", generated: false, cost: null, path: null },
        ],
      }),
      session({ session_id: "h2", name: "plain", live: false, pid: null, tmux: null, focus: "not_live" }),
    ]));
    renderView();
    expect((await screen.findByText("Add summaries")).closest("button")).toHaveAttribute("title", "look at the notes");
    expect(screen.getAllByRole("button", { name: /show summary/i })).toHaveLength(1);
    expect(screen.getByText("$5.93")).toHaveAttribute("title", expect.stringContaining("main $4.73 · subagents $1.20 (8)"));
    expect(screen.queryByText("Second run")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /show summary/i }));
    expect(screen.getByText("Second run")).toBeInTheDocument();
    expect(screen.getByText("First run")).toBeInTheDocument();
    const copyPath = screen.getByRole("button", { name: "Copy summary path" });
    expect(copyPath).toHaveAttribute("title", "Copy summary path: ~/notes/summaries/h1.md");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await userEvent.click(copyPath);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("/Users/me/notes/summaries/h1.md"));
    expect(screen.getByText("2026-10-16 11:00")).toBeInTheDocument();
  });

  it("shows live sessions while the history is still loading", async () => {
    useSettingsStore.setState({ sessionHistoryDays: 30 });
    listClaudeSessions.mockImplementation((days: number) =>
      days === 0 ? Promise.resolve(snapshot([session({ name: "running now" })])) : new Promise(() => {}),
    );
    renderView();
    expect(await screen.findByText("running now")).toBeInTheDocument();
    expect(screen.getByText("Loading history…")).toBeInTheDocument();
    expect(listClaudeSessions).toHaveBeenCalledWith(0, "");
  });

  it("generates a summary for a live session and retitles it", async () => {
    const live = session({ session_id: "l1", name: "live one" });
    listClaudeSessions.mockResolvedValueOnce(snapshot([live]));
    listClaudeSessions.mockResolvedValue(snapshot([
      {
        ...live,
        name: "Fix the flaky test",
        original_name: "live one",
        summaries: [{ date: new Date().toISOString(), title: "Fix the flaky test", body: "## Goal\nStabilise CI", generated: true, cost: null, path: null }],
      },
    ]));
    generateLiveSessionSummary.mockResolvedValue({});
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: /show summary/i }));
    await userEvent.click(screen.getByRole("button", { name: "Generate summary" }));
    expect(generateLiveSessionSummary).toHaveBeenCalledWith("l1", false);
    expect(await screen.findByText("Fix the flaky test")).toBeInTheDocument();
    expect(screen.getByText("Stabilise CI")).toBeInTheDocument();
    expect(screen.getByText(/App summary/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Regenerate summary" })).toBeInTheDocument();
  });

  it("labels an app-generated summary on a history session, without a generate button", async () => {
    listClaudeSessions.mockResolvedValue(snapshot([
      session({
        session_id: "h3",
        name: "Gen title",
        live: false,
        pid: null,
        tmux: null,
        focus: "not_live",
        summaries: [{ date: new Date().toISOString(), title: "Gen title", body: "## Goal\nKept", generated: true, cost: null, path: null }],
      }),
    ]));
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: /show summary/i }));
    expect(screen.getByText(/App summary/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /generate summary|regenerate summary/i })).not.toBeInTheDocument();
  });

  it("filters history sessions by search text, leaving live ones visible", async () => {
    const past = { live: false, pid: null, tmux: null, focus: "not_live" as const };
    listClaudeSessions.mockResolvedValue(snapshot([
      session({ session_id: "l1", name: "live one" }),
      session({ ...past, session_id: "h1", name: "Fix login", git_branch: "fix/login" }),
      session({ ...past, session_id: "h2", name: "Refactor sync", git_branch: "refactor/sync" }),
    ]));
    renderView();
    const box = await screen.findByRole("searchbox", { name: "Filter history" });
    await userEvent.type(box, "SYNC");
    expect(screen.getByText("Refactor sync")).toBeInTheDocument();
    expect(screen.queryByText("Fix login")).not.toBeInTheDocument();
    expect(screen.getByText("live one")).toBeInTheDocument();
    expect(screen.getByText("History · 1 of 2")).toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, "nothing here");
    expect(screen.getByText("No sessions match “nothing here”.")).toBeInTheDocument();

    await userEvent.type(box, "{Escape}");
    expect(screen.getByText("Fix login")).toBeInTheDocument();
    expect(screen.getByText("Refactor sync")).toBeInTheDocument();
  });

  describe("remote sessions", () => {
    const remote = (over: Partial<RemoteSession> = {}): RemoteSession => ({
      ...session({ session_id: "r1", name: "remote one", cwd: "/home/lynks/code/widgets", repo: "acme/widgets", tmux: { session: "main", window: "@2", pane: "%7", label: "main:2" }, focus: "no_terminal", pid: null }),
      host_id: 1,
      host_name: "koza",
      host_ssh_target: "koza",
      ...over,
    });
    const hostRow = (over: Partial<HostSessions> = {}): HostSessions => ({ host_id: 1, host_name: "koza", status: "ok", error: null, sessions: [remote()], ...over });

    it("shows a remote session with its host badge and only the copy-ssh action", async () => {
      listRemoteSessions.mockResolvedValue([hostRow()]);
      renderView();
      await screen.findByText("remote one");
      expect(screen.getByTitle("Host: koza")).toBeInTheDocument();
      const copy = screen.getByRole("button", { name: /Copy ssh/ });
      expect(copy).toHaveAttribute("title", expect.stringContaining("ssh -t -- koza"));
      expect(copy).toHaveAttribute("title", expect.stringContaining("select-pane -t %7"));
      // the local actions stay on the local rows only
      expect(screen.getAllByRole("button", { name: /Focus/ })).toHaveLength(3);
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      await userEvent.click(copy);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^ssh -t -- koza /)));
    });

    it("a remote row cannot be expanded to generate a summary", async () => {
      listRemoteSessions.mockResolvedValue([hostRow()]);
      renderView();
      await screen.findByText("remote one");
      expect(screen.getByText("remote one").closest("button")).toBeNull();
    });

    it("shows an unreachable host as a muted row and keeps the local list", async () => {
      listRemoteSessions.mockResolvedValue([
        hostRow(),
        hostRow({ host_id: 2, host_name: "nija", status: "unreachable", error: "ssh: connection refused", sessions: [] }),
      ]);
      renderView();
      await screen.findByText("remote one");
      expect(screen.getByText("live one")).toBeInTheDocument();
      expect(screen.getByText("unreachable")).toBeInTheDocument();
      expect(screen.getByText("ssh: connection refused", { exact: false })).toBeInTheDocument();
    });

    it("filters by host", async () => {
      listRemoteSessions.mockResolvedValue([hostRow()]);
      renderView();
      await screen.findByText("remote one");
      await userEvent.selectOptions(screen.getByLabelText("Filter by host"), "local");
      expect(screen.queryByText("remote one")).not.toBeInTheDocument();
      expect(screen.getByText("live one")).toBeInTheDocument();
      await userEvent.selectOptions(screen.getByLabelText("Filter by host"), "host:1");
      expect(screen.getByText("remote one")).toBeInTheDocument();
      expect(screen.queryByText("live one")).not.toBeInTheDocument();
    });

    it("has no host UI when no host is configured", async () => {
      renderView();
      await screen.findByText("live one");
      expect(screen.queryByLabelText("Filter by host")).not.toBeInTheDocument();
    });

    it("builds the ssh attach command per case", () => {
      const base = { host_ssh_target: "koza", harness: "claude", session_id: "abc", cwd: "/home/x/my app", job_id: null, tmux: null };
      expect(sshAttachCommand({ ...base, tmux: { session: "main", window: "@2", pane: "%7", label: null } })).toBe(
        String.raw`ssh -t -- koza '$SHELL -lic '\''tmux attach -t =main \; select-window -t @2 \; select-pane -t %7'\'''`,
      );
      expect(sshAttachCommand({ ...base, job_id: "job1" })).toContain("claude attach job1");
      expect(sshAttachCommand(base)).toContain("cd -- ");
      expect(sshAttachCommand(base)).toContain("claude --resume abc");
      expect(sshAttachCommand({ ...base, harness: "mystery" })).toBeNull();
    });
  });
});

describe("SessionsView tab badges", () => {
  const run = (id: number, status: string, endedAt: string) => ({
    id,
    routine_name: "Babysit",
    context_label: `org/app#${id}`,
    status,
    ended_at: endedAt,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useSettingsStore.setState({ showDesktopSessions: false });
    useUIStore.setState({ sessionsTab: "terminal" });
    routineRunUnseen.mockResolvedValue([]);
    routineRunMarkSeen.mockResolvedValue(undefined);
    listClaudeSessions.mockResolvedValue(snapshot([session({ session_id: "w1", name: "waiting one", waiting_for: "input needed" })]));
  });

  it("counts sessions waiting for input on the Terminal tab", async () => {
    routineRunList.mockResolvedValue([]);
    renderView();
    const tab = screen.getByRole("tab", { name: /Terminal sessions/ });
    await waitFor(() => expect(tab).toHaveTextContent("1"));
    expect(screen.getByRole("tab", { name: /^Routines$/ })).toBeInTheDocument();
  });

  it("counts unseen runs on the Routines tab, and opening the tab alone doesn't clear them", async () => {
    routineRunList.mockResolvedValue([]);
    routineRunUnseen.mockResolvedValue([run(1, "needs_attention", new Date().toISOString()), run(2, "error", new Date().toISOString())]);
    renderView();
    const tab = screen.getByRole("tab", { name: /Routines/ });
    await waitFor(() => expect(tab).toHaveTextContent("2"));
    expect(tab.querySelector(".n-error")).not.toBeNull();
    await userEvent.click(tab);
    expect(tab).toHaveTextContent("2");
    expect(routineRunMarkSeen).not.toHaveBeenCalled();
  });

  it("shows the number of active routine runs on the Routines tab", async () => {
    routineRunList.mockImplementation(async (f: { statuses?: string[] }) =>
      [run(1, "running", new Date().toISOString()), run(2, "queued", new Date().toISOString())].filter((r) => !f?.statuses || f.statuses.includes(r.status)),
    );
    renderView();
    const tab = screen.getByRole("tab", { name: /Routines/ });
    await waitFor(() => expect(tab).toHaveTextContent("2"));
    expect(tab.querySelector(".n-info")).not.toBeNull();
  });
});

describe("helpers", () => {
  it("abbreviates home dirs", () => {
    expect(tildePath("/Users/me/projects")).toBe("~/projects");
    expect(tildePath("/home/me")).toBe("~");
    expect(tildePath("/opt/x")).toBe("/opt/x");
  });

  it("quotes cwd in resume command", () => {
    expect(resumeCommand({ cwd: "/a/b", session_id: "id", harness: "claude" })).toBe("cd /a/b; claude --resume id");
    expect(resumeCommand({ cwd: "/a b/it's", session_id: "id", harness: "claude" })).toBe(`cd '/a b/it'\\''s'; claude --resume id`);
    expect(resumeCommand({ cwd: "/a", session_id: "ses_x", harness: "opencode" })).toBe("cd /a; opencode --session ses_x");
    // An unknown or missing harness has no resume command: never silently `claude --resume`.
    expect(resumeCommand({ cwd: "/a", session_id: "01a1c0cb-03cb", harness: "codex" })).toBe("cd /a; codex resume 01a1c0cb-03cb");
    expect(resumeCommand({ cwd: "/a", session_id: "id", harness: "gemini" })).toBeNull();
    expect(resumeCommand({ cwd: "/a", session_id: "id", harness: null })).toBeNull();
    expect(resumeCommand({ cwd: "/a", session_id: "id" })).toBeNull();
  });
  it("matches session search on all words, case-insensitively, across fields", () => {
    const s = session({
      name: "Fix login",
      git_branch: "fix/oauth",
      cwd: "/Users/me/projects/back",
      summaries: [{ date: null, title: null, body: "Patched the token refresh", generated: false, cost: null, path: null }],
    });
    expect(matchesSessionSearch(s, "")).toBe(true);
    expect(matchesSessionSearch(s, "  ")).toBe(true);
    expect(matchesSessionSearch(s, "LOGIN")).toBe(true);
    expect(matchesSessionSearch(s, "oauth")).toBe(true);
    expect(matchesSessionSearch(s, "~/projects/back")).toBe(true);
    expect(matchesSessionSearch(s, "token refresh")).toBe(true);
    expect(matchesSessionSearch(s, "login front")).toBe(false);
  });

  it("shows harness badges and a filter once several harnesses are listed, with Claude-only actions hidden", async () => {
    listClaudeSessions.mockResolvedValue(
      snapshot([
        session({ session_id: "c1", name: "claude one" }),
        session({ session_id: "o1", name: "opencode one", harness: "opencode", focus: "no_terminal", tmux: null }),
      ]),
    );
    renderView();
    await screen.findByText("opencode one");
    expect(screen.getByTitle("Harness: opencode")).toBeInTheDocument();
    expect(screen.getByTitle("Harness: claude")).toBeInTheDocument();
    // Only the Claude row has a Focus button.
    expect(screen.getAllByRole("button", { name: /Focus/ })).toHaveLength(1);

    await userEvent.selectOptions(screen.getByLabelText("Filter by harness"), "opencode");
    expect(screen.queryByText("claude one")).not.toBeInTheDocument();
    expect(screen.getByText("opencode one")).toBeInTheDocument();
  });

  it("hides live Claude Desktop sessions until asked, but keeps them in history", async () => {
    listClaudeSessions.mockResolvedValue(snapshot([
      session({ session_id: "cli1", name: "terminal one", entrypoint: "cli" }),
      session({ session_id: "d1", name: "desktop one", entrypoint: "claude-desktop", tmux: null, focus: "no_terminal" }),
      session({ session_id: "d2", name: "desktop history", entrypoint: "claude-desktop", live: false, pid: null, tmux: null, focus: "not_live" }),
    ]));
    renderView();
    expect(await screen.findByText("terminal one")).toBeInTheDocument();
    expect(screen.queryByText("desktop one")).not.toBeInTheDocument();
    expect(screen.getByText("desktop history")).toBeInTheDocument();
    expect(screen.getByText(/1 Desktop hidden/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: /show claude desktop/i }));
    expect(await screen.findByText("desktop one")).toBeInTheDocument();
    expect(screen.getAllByText("desktop")).toHaveLength(2);
  });

  it("shows no harness UI when only one harness is present", async () => {
    listClaudeSessions.mockResolvedValue(snapshot([session()]));
    renderView();
    await screen.findByText("live one");
    expect(screen.queryByLabelText("Filter by harness")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Harness: claude")).not.toBeInTheDocument();
  });

});

describe("CacheChip", () => {
  const now = 1_796_896_800_000;

  it("counts down a warm cache and warns under 10 minutes", () => {
    const { rerender } = render(<CacheChip cache={{ expires_at: now + 42 * 60_000, tokens: 180_000, ttl: "1h" }} now={now} />);
    const chip = screen.getByText("cache 42m · 180k");
    expect(chip.className).toBe("chip");
    expect(chip.title).toContain("TTL 1h");
    rerender(<CacheChip cache={{ expires_at: now + 4 * 60_000 + 1, tokens: 180_000, ttl: "1h" }} now={now} />);
    expect(screen.getByText("cache 5m · 180k").className).toBe("chip warn");
  });

  it("shows the re-write cost once cold", () => {
    render(<CacheChip cache={{ expires_at: now - 1, tokens: 1_200_000, ttl: "5m" }} now={now} />);
    expect(screen.getByText("cold · ↻1.20M").className).toBe("chip bad");
  });
});
