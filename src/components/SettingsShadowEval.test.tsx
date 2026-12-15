import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ShadowEvalConfig, ShadowEvalSettings } from "../lib/types";

const shadowEvalSettings = vi.fn();
const shadowEvalSetSettings = vi.fn((s: ShadowEvalSettings) => Promise.resolve(s));
vi.mock("../lib/api", () => ({
  api: {
    shadowEvalSettings: () => shadowEvalSettings(),
    shadowEvalSetSettings: (s: ShadowEvalSettings) => shadowEvalSetSettings(s),
    aiProfileList: () =>
      Promise.resolve([
        { id: 1, name: "Claude", harness: "claude", model: "", settings: {}, host_id: null, is_default: true },
        { id: 2, name: "Shadow (Codex)", harness: "codex", model: "gpt-6.3-astra", settings: { allow_full: true }, host_id: null, is_default: false },
        { id: 3, name: "Remote", harness: "claude", model: "", settings: {}, host_id: 5, is_default: false },
      ]),
    aiHarnessModels: () => Promise.resolve([]),
  },
}));

import { ShadowEvalSection } from "./SettingsShadowEval";

const config = (over: Partial<ShadowEvalSettings> = {}): ShadowEvalConfig => ({
  settings: {
    enabled: false,
    shadow_profile_id: null,
    shadow_model: "",
    oracle_a_profile_id: null,
    oracle_b_profile_id: null,
    merger: "a",
    routine_keys: ["issue_plan", "issue_implement", "address-small-issue"],
    ...over,
  },
  routines: [
    { key: "issue_plan", name: "Plan issue" },
    { key: "issue_implement", name: "Implement plan" },
    { key: "my_issue_routine", name: "Mine" },
  ],
  scratch_root: "/home/u/scratch/shadow-eval",
});

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ShadowEvalSection />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  shadowEvalSettings.mockReset();
  shadowEvalSetSettings.mockClear();
});

describe("ShadowEvalSection", () => {
  it("is off by default and shows only the switch", async () => {
    shadowEvalSettings.mockResolvedValue(config());
    renderSection();
    const toggle = await screen.findByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByLabelText("Reviewer A")).toBeNull();
    await userEvent.click(toggle);
    await waitFor(() => expect(shadowEvalSetSettings).toHaveBeenCalledWith(expect.objectContaining({ enabled: true })));
  });

  it("offers local profiles only and saves the routine checklist", async () => {
    shadowEvalSettings.mockResolvedValue(config({ enabled: true, shadow_profile_id: 2 }));
    renderSection();
    const reviewer = (await screen.findByLabelText("Reviewer A")) as HTMLSelectElement;
    await waitFor(() => expect(reviewer.options.length).toBe(3));
    expect([...reviewer.options].map((o) => o.textContent)).not.toContain("Remote (claude)");
    const plan = screen.getByRole("checkbox", { name: /Plan issue/ }) as HTMLInputElement;
    expect(plan.checked).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: /Mine/ }));
    await waitFor(() =>
      expect(shadowEvalSetSettings).toHaveBeenCalledWith(
        expect.objectContaining({ routine_keys: ["issue_plan", "issue_implement", "address-small-issue", "my_issue_routine"] }),
      ),
    );
    await userEvent.selectOptions(screen.getByLabelText("Merged by"), "b");
    await waitFor(() => expect(shadowEvalSetSettings).toHaveBeenLastCalledWith(expect.objectContaining({ merger: "b" })));
  });
});
