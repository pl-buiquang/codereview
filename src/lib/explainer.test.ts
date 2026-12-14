import { describe, it, expect, vi } from "vitest";

vi.mock("./api", () => ({ api: { openInDefaultApp: vi.fn(() => Promise.resolve()) } }));

import { api } from "./api";
import { explainerAction, explainerUrl, viewFinished } from "./explainer";
import type { ExplainerStatus } from "./types";

const status = (state: ExplainerStatus["state"]): ExplainerStatus => ({
  state,
  generated_at: null,
  path: null,
  rel: null,
});

describe("explainer", () => {
  it("addresses a page through the crexp scheme, with a cache-busting version", () => {
    expect(explainerUrl("pr/acme/widgets/3.html")).toBe("crexp://localhost/pr/acme/widgets/3.html");
    expect(explainerUrl("pr/acme/widgets/3.html", "2026-12-14T10:00:00+00:00")).toBe(
      "crexp://localhost/pr/acme/widgets/3.html?v=2026-12-14T10%3A00%3A00%2B00%3A00",
    );
  });

  it("generates when there is no page, and only views otherwise", () => {
    expect(explainerAction(undefined, null)).toMatchObject({ disabled: true, viewOnly: true });
    expect(explainerAction(status("none"), null)).toMatchObject({ label: "Generate PR explainer", viewOnly: false, disabled: false });
    expect(explainerAction(status("none"), "AI is off")).toMatchObject({ disabled: true, title: "AI is off" });
    expect(explainerAction(status("running"), "AI is off")).toMatchObject({ label: "Generating PR explainer…", viewOnly: true, disabled: false });
    expect(explainerAction(status("ready"), null)).toMatchObject({ label: "View PR explainer", viewOnly: true });
    expect(explainerAction(status("stale"), null).label).toBe("View PR explainer (outdated)");
  });

  it("views a finished plan explainer in the browser, and nothing without a page", () => {
    const base = { kind: "plan" as const, review_id: null, card_id: "c", status: "done" as const, error: null };
    viewFinished({ ...base, path: "/x/plan.html" })!();
    expect(api.openInDefaultApp).toHaveBeenCalledWith("/x/plan.html");
    expect(viewFinished({ ...base, path: null })).toBeNull();
  });
});
