import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RoutineRun, ShadowEvalConfig } from "../../lib/types";

const routineRunList = vi.fn();
const hostStates = vi.fn();
const routineRunUnseen = vi.fn(() => Promise.resolve([] as RoutineRun[]));
const routineRunMarkSeen = vi.fn((_id: number | null) => Promise.resolve());
const evalConfig = (enabled: boolean): ShadowEvalConfig => ({
  settings: { enabled, shadow_profile_id: null, shadow_model: "", oracle_a_profile_id: null, oracle_b_profile_id: null, merger: "a", routine_keys: [] },
  routines: [],
  scratch_root: "",
});
const shadowEvalSettings = vi.fn(() => Promise.resolve(evalConfig(false)));
vi.mock("../../lib/api", () => ({
  api: {
    routineRunList: (...a: unknown[]) => routineRunList(...a),
    routineRunUnseen: () => routineRunUnseen(),
    routineRunMarkSeen: (id: number | null) => routineRunMarkSeen(id),
    routineList: () => Promise.resolve([]),
    aiHarnesses: () => Promise.resolve([{ id: "claude", name: "Claude Code", available: true, caps: {} }]),
    routineRunEvents: () => Promise.resolve([]),
    hostList: () => Promise.resolve([{ id: 5, name: "koza", type: "ssh", ssh_target: "koza", remote_endpoint: "7", enabled: true, last_seen: null, last_protocol: null, last_version: null }]),
    hostStates: (...a: unknown[]) => hostStates(...a),
    routineRunStop: () => Promise.resolve(),
    routineRunRelaunch: () => Promise.resolve(),
    resumeClaudeSession: () => Promise.resolve(),
    routineRunGet: (id: number) => Promise.resolve(run({ id })),
    shadowEvalSettings: () => shadowEvalSettings(),
  },
}));

import { RoutinesRunsTab } from "./RoutinesRunsTab";

const run = (over: Partial<RoutineRun> = {}): RoutineRun => ({
  id: 1,
  routine_id: 1,
  routine_key: "babysit",
  routine_name: "Babysit",
  context_type: "pr",
  context_key: "pr:o/n#1",
  context_label: "o/n#1",
  context: { kind: "pr", id: "c1", base_paths: [] },
  status: "running",
  note: "",
  model: "",
  session_id: null,
  cwd: null,
  result_text: null,
  error: null,
  cost_usd: 0,
  num_turns: 0,
  harness: "claude",
  host_id: null,
  queued_at: new Date().toISOString(),
  started_at: new Date().toISOString(),
  ended_at: null,
  seen_at: null,
  eval_id: null,
  eval_role: null,
  ...over,
});

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RoutinesRunsTab />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  hostStates.mockReset().mockResolvedValue([{ host_id: 5, state: { state: "connected", protocol: 1, version: "0.6.0" } }]);
});

describe("RoutinesRunsTab remote runs", () => {
  it("badges a run with its host and none for a local one", async () => {
    routineRunList.mockResolvedValue([run({ id: 1, host_id: 5 }), run({ id: 2, context_key: "pr:o/n#2", context_label: "o/n#2" })]);
    renderTab();
    const badges = await screen.findAllByTestId("run-host-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe("koza");
  });

  it("flags a running remote run whose host connection is down", async () => {
    hostStates.mockResolvedValue([{ host_id: 5, state: { state: "unreachable", error: "Connection timed out" } }]);
    routineRunList.mockResolvedValue([run({ host_id: 5 })]);
    renderTab();
    expect(await screen.findByText("disconnected")).toBeTruthy();
  });

  it("shows a remote failure readably in the run header", async () => {
    const user = userEvent.setup();
    routineRunList.mockResolvedValue([run({ host_id: 5, status: "error", error: "host_unreachable: ssh: Connection refused", ended_at: new Date().toISOString() })]);
    renderTab();
    await user.click(await screen.findByRole("button", { name: /Babysit/ }));
    const warn = await screen.findByText(/The host could not be reached/);
    expect(warn.textContent).toBe("The host could not be reached: ssh: Connection refused");
    expect(within(document.body).queryByRole("button", { name: /Resume/ })).toBeNull();
  });
});

describe("RoutinesRunsTab unseen runs", () => {
  it("marks a finished unseen run seen when it is selected, and offers Mark all seen", async () => {
    const user = userEvent.setup();
    const done = run({ id: 3, routine_name: "AI review", status: "ok", ended_at: new Date().toISOString() });
    routineRunList.mockResolvedValue([done]);
    routineRunUnseen.mockResolvedValue([done]);
    renderTab();
    expect(await screen.findByLabelText("Not seen yet")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: /Mark all seen \(1\)/ }));
    expect(routineRunMarkSeen).toHaveBeenCalledWith(null);
    routineRunMarkSeen.mockClear();
    await user.click(screen.getByRole("button", { name: /AI review/ }));
    await waitFor(() => expect(routineRunMarkSeen).toHaveBeenCalledWith(3));
  });
});

describe("RoutinesRunsTab evaluation runs", () => {
  it("hides evaluation runs until asked and badges them by role", async () => {
    shadowEvalSettings.mockResolvedValue(evalConfig(true));
    routineRunList.mockImplementation((f: { include_eval?: boolean }) =>
      Promise.resolve(f.include_eval ? [run({ id: 2, eval_id: 4, eval_role: "shadow", status: "ok", ended_at: new Date().toISOString() }), run()] : [run()]),
    );
    renderTab();
    const toggle = await screen.findByRole("checkbox", { name: /Evaluation runs/ });
    expect(screen.queryByTestId("run-eval-badge")).toBeNull();
    await userEvent.click(toggle);
    expect((await screen.findByTestId("run-eval-badge")).textContent).toBe("shadow");
    await userEvent.click(screen.getByTestId("run-eval-badge").closest("button")!);
    expect(await screen.findByRole("button", { name: "Open evaluation" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });
});
