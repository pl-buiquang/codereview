import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ShadowEval } from "../../lib/types";

const shadowEvalList = vi.fn();
const shadowEvalDelete = vi.fn((_id: number) => Promise.resolve());
vi.mock("../../lib/api", () => ({
  api: {
    shadowEvalList: (...a: unknown[]) => shadowEvalList(...a),
    shadowEvalDelete: (id: number) => shadowEvalDelete(id),
    openUrl: () => Promise.resolve(),
  },
}));

import { EvaluationsTab } from "./EvaluationsTab";
import { useUIStore } from "../../store";

const evaluation = (over: Partial<ShadowEval> = {}): ShadowEval => ({
  id: 4,
  primary_run_id: 10,
  shadow_run_id: 11,
  routine_key: "issue_implement",
  context_label: "acme/widgets#7",
  adapter: "diff",
  status: "done",
  error: null,
  labels: { A: "shadow", B: "primary" },
  scratch_dir: "/home/u/scratch/shadow-eval/x",
  base_sha: "abc",
  shadow_profile_id: 2,
  shadow_model: "",
  oracle_a_profile_id: null,
  oracle_b_profile_id: null,
  merger: "a",
  summary_md: "### Verdict\n`shadow`, high: it covers the empty list.\n\n### Better in shadow\n\n```rust\nfn a() {}\n```\n",
  verdict: "`shadow`, high: it covers the empty list.",
  created_at: new Date().toISOString(),
  finished_at: new Date().toISOString(),
  runs: [
    { role: "primary", run_id: 10, status: "ok", harness: "claude", model: "", cost_usd: 1.5, started_at: null, ended_at: null },
    { role: "shadow", run_id: 11, status: "ok", harness: "codex", model: "gpt-6.3-astra", cost_usd: 0, started_at: null, ended_at: null },
  ],
  ...over,
});

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <EvaluationsTab />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  shadowEvalList.mockReset();
  shadowEvalDelete.mockClear();
});

describe("EvaluationsTab", () => {
  it("lists evaluations with their verdict and shows the merged summary", async () => {
    shadowEvalList.mockResolvedValue([evaluation()]);
    renderTab();
    const row = await screen.findByRole("button", { name: /issue_implement/ });
    expect(row.textContent).toContain("it covers the empty list");
    await userEvent.click(row);
    expect(await screen.findByRole("heading", { name: "Better in shadow" })).toBeTruthy();
    expect(document.querySelector(".eval-summary pre")?.textContent).toContain("fn a() {}");
    expect(screen.getByText(/A = shadow, B = primary/)).toBeTruthy();
    expect(screen.getByText("gpt-6.3-astra", { exact: false })).toBeTruthy();
  });

  it("opens a run's transcript in the Routines tab", async () => {
    shadowEvalList.mockResolvedValue([evaluation()]);
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: /issue_implement/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Transcript" })[1]);
    expect(useUIStore.getState().sessionsTab).toBe("routines");
    expect(useUIStore.getState().routineRunFocus).toBe(11);
  });

  it("keeps a running evaluation from being deleted", async () => {
    shadowEvalList.mockResolvedValue([evaluation({ status: "evaluating", summary_md: null, verdict: null })]);
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: /issue_implement/ }));
    expect((screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/comparing the outputs, blind/)).toBeTruthy();
  });

  it("deletes a finished evaluation", async () => {
    shadowEvalList.mockResolvedValue([evaluation()]);
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: /issue_implement/ }));
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(shadowEvalDelete).toHaveBeenCalledWith(4));
  });

  it("selects the evaluation a notification asked for", async () => {
    shadowEvalList.mockResolvedValue([evaluation({ id: 9, routine_key: "issue_plan" }), evaluation()]);
    useUIStore.getState().showEvaluation(9);
    renderTab();
    expect(await screen.findByRole("heading", { name: /issue_plan/ })).toBeTruthy();
  });
});
