import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PrArtifact, RoutineRun } from "../lib/types";

const routineRunList = vi.fn();
const boardCardForPr = vi.fn();
const ghArtifactsSettings = vi.fn();
const prArtifactsList = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    routineRunList: (...a: unknown[]) => routineRunList(...a),
    boardCardForPr: (...a: unknown[]) => boardCardForPr(...a),
    boardMetaTags: () => Promise.resolve([]),
    ghArtifactsSettings: () => ghArtifactsSettings(),
    prArtifactsList: (...a: unknown[]) => prArtifactsList(...a),
    prArtifactsRefresh: () => Promise.resolve([]),
    mirrorPrMeta: () => Promise.resolve(null),
    prMeta: () => Promise.resolve({ url: "https://github.com/Acme/widgets/pull/7", headRefOid: "head2" }),
    openUrl: vi.fn(() => Promise.resolve()),
  },
}));

import { ContextPane } from "./ContextPane";
import { useUIStore } from "../store";

const run = (over: Partial<RoutineRun>): RoutineRun => ({
  id: 1,
  routine_id: 1,
  routine_key: "ai_review",
  routine_name: "AI review",
  context_type: "pr",
  context_key: "pr:acme/widgets#7",
  context_label: "acme/widgets#7",
  context: { kind: "pr", id: "acme/widgets#7", base_paths: [] } as RoutineRun["context"],
  status: "ok",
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
  ended_at: new Date().toISOString(),
  seen_at: null,
  eval_id: null,
  eval_role: null,
  ...over,
});

function renderPane() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ContextPane owner="Acme" name="widgets" number={7} />
    </QueryClientProvider>,
  );
}

describe("ContextPane routine runs", () => {
  beforeEach(() => {
    routineRunList.mockReset();
    boardCardForPr.mockReset().mockResolvedValue(null);
    ghArtifactsSettings.mockReset().mockResolvedValue({ enabled: false });
    prArtifactsList.mockReset().mockResolvedValue([]);
  });

  it("lists the PR's runs with their full result and opens one in Sessions", async () => {
    routineRunList.mockResolvedValue([
      run({ id: 4, result_text: "## Verdict\n\nLooks **good**" }),
      run({ id: 3, routine_name: "Rebase", status: "error", error: "boom" }),
    ]);
    const showRoutineRun = vi.fn();
    useUIStore.setState({ showRoutineRun });
    renderPane();

    expect(await screen.findByText("Verdict")).toBeTruthy();
    expect(screen.getByText("good").tagName).toBe("STRONG");
    expect(screen.getByText("boom")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(routineRunList).toHaveBeenCalledWith({ context_key: "pr:acme/widgets#7", limit: 10 });

    await userEvent.click(screen.getAllByRole("button", { name: "Open" })[0]);
    expect(showRoutineRun).toHaveBeenCalledWith(4);
  });

  it("shows an empty state", async () => {
    routineRunList.mockResolvedValue([]);
    renderPane();
    expect(await screen.findByText("No routine runs yet.")).toBeTruthy();
  });
});

const artifact = (over: Partial<PrArtifact>): PrArtifact => ({
  number: 1,
  name: "Assessment",
  type: "generic",
  body: "## Focus\n\nCheck **auth**",
  commit_oid: "head2",
  author: "octo",
  updated_by: "octo",
  created_at: null,
  updated_at: null,
  ...over,
});

describe("ContextPane GitHub artifacts", () => {
  beforeEach(() => {
    routineRunList.mockReset().mockResolvedValue([]);
    boardCardForPr.mockReset().mockResolvedValue(null);
    ghArtifactsSettings.mockReset().mockResolvedValue({ enabled: true });
    prArtifactsList.mockReset();
  });

  it("is hidden while the feature is off", async () => {
    ghArtifactsSettings.mockResolvedValue({ enabled: false });
    renderPane();
    expect(await screen.findByText("No routine runs yet.")).toBeTruthy();
    expect(screen.queryByText("GitHub artifacts")).toBeNull();
    expect(prArtifactsList).not.toHaveBeenCalled();
  });

  it("lists artifacts, flags older commits and renders HTML sandboxed", async () => {
    prArtifactsList.mockResolvedValue([
      artifact({}),
      artifact({ number: 2, name: "Visual Diff", type: "embedded_html", body: "<p>diff</p>", commit_oid: "head1" }),
    ]);
    renderPane();
    const rows = await screen.findAllByTestId("context-artifact");
    expect(rows).toHaveLength(2);
    expect(prArtifactsList).toHaveBeenCalledWith("Acme", "widgets", 7);
    expect(await screen.findByText("earlier commit")).toBeTruthy();

    await userEvent.click(rows[0]);
    expect((await screen.findByText("auth")).tagName).toBe("STRONG");

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Artifact" }), "2");
    const frame = screen.getByTitle("Visual Diff");
    expect(frame.getAttribute("srcdoc")).toBe("<p>diff</p>");
    expect(frame.getAttribute("sandbox")).toContain("allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
  });
});
