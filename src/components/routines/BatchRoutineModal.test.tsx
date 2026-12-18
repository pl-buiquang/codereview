import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Routine, RoutineOption } from "../../lib/types";
import { boardCard } from "../../test/boardCard";

const routineListForContext = vi.fn();
const routineLaunch = vi.fn();
const toastWarning = vi.fn();
vi.mock("../../lib/api", () => ({
  api: {
    routineListForContext: (...a: unknown[]) => routineListForContext(...a),
    routineLaunch: (...a: unknown[]) => routineLaunch(...a),
  },
}));
vi.mock("../../lib/toast", () => ({
  toast: { warning: (m: string) => toastWarning(m), success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { BatchRoutineModal, mergeRoutineOptions } from "./BatchRoutineModal";
import { useSettingsStore } from "../../lib/settings";

const routine = (id: number, name: string): Routine =>
  ({ id, key: name.toLowerCase(), name, description: "", needs_worktree: false, model: "" }) as Routine;
const babysit = routine(1, "Babysit");
const plan = routine(2, "Plan");

const a = boardCard({ id: "A", number: 1 });
const b = boardCard({ id: "B", number: 2 });
const c = boardCard({ id: "C", number: 3 });

const optionsFor: Record<string, RoutineOption[]> = {
  A: [{ routine: babysit, active_run: null, blocked: null }],
  B: [{ routine: babysit, active_run: { id: 5 } as RoutineOption["active_run"], blocked: null }],
  C: [
    { routine: babysit, active_run: null, blocked: null },
    { routine: plan, active_run: null, blocked: "no tracker" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ aiEnabled: true });
  routineListForContext.mockImplementation((ctx: { id: string }) => Promise.resolve(optionsFor[ctx.id]));
  routineLaunch.mockResolvedValue({});
});

describe("mergeRoutineOptions", () => {
  it("splits each routine's cards into eligible, running and blocked", () => {
    const merged = mergeRoutineOptions([a, b, c], [optionsFor.A, optionsFor.B, optionsFor.C]);
    expect(merged.map((o) => [o.routine.name, o.eligible.map((x) => x.id), o.running.map((x) => x.id), o.blocked.length])).toEqual([
      ["Babysit", ["A", "C"], ["B"], 0],
      ["Plan", [], [], 1],
    ]);
  });
});

describe("BatchRoutineModal", () => {
  it("launches one run per eligible card and reports the skipped ones", async () => {
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BatchRoutineModal cards={[a, b, c]} onClose={onClose} />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /Babysit/ }));
    expect(screen.getByText(/Skips 1: 1 already running/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Plan/ }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Run on 2" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(routineLaunch.mock.calls.map((call) => call[1].id)).toEqual(["A", "C"]);
    expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining("Babysit: 2 launched · 1 skipped"));
    expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining("acme/back#2 — already running"));
  });
});
