import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const invokeMock = vi.fn(() => Promise.resolve());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...(a as [])) }));

import { activityArgs, activityView, flushActivity, setActivityEnabled, track } from "./activity";

describe("activityArgs", () => {
  it("keeps ids, flags and short strings but drops free text and long values", () => {
    expect(
      activityArgs({
        reviewId: 3,
        draft: false,
        owner: "acme",
        model: null,
        body: "nit: rename",
        message: "hello",
        path: "x".repeat(200),
        basePaths: ["~/src"],
        lines: [1, 2],
      }),
    ).toEqual({ reviewId: 3, draft: false, owner: "acme", model: null, basePaths: ["~/src"] });
  });

  it("ignores non-object args", () => {
    expect(activityArgs(undefined)).toBeUndefined();
    expect(activityArgs([1])).toBeUndefined();
  });
});

describe("activityView", () => {
  const base = { tabs: [{ id: "home", kind: "home" as const }], activeTabId: "home", homeSection: "board" as const, homeRepoId: null };

  it("names the home section, or the repo shown in it", () => {
    expect(activityView(base)).toEqual({ tab: "home", section: "board" });
    expect(activityView({ ...base, homeRepoId: 4 })).toEqual({ tab: "home", repoId: 4 });
  });

  it("names the review of a review tab", () => {
    const tabs = [...base.tabs, { id: "review-9", kind: "review" as const, reviewId: 9, repoId: 2 }];
    expect(activityView({ ...base, tabs, activeTabId: "review-9" })).toEqual({ tab: "review", reviewId: 9, repoId: 2 });
  });
});

describe("track", () => {
  beforeEach(() => {
    invokeMock.mockClear();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  });
  afterEach(() => {
    setActivityEnabled(false);
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("drops events while disabled", () => {
    track("view", { tab: "home" });
    flushActivity();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("sends queued events in one batch", () => {
    setActivityEnabled(true);
    track("view", { tab: "home" });
    track("shortcut", { id: "nextFile" });
    flushActivity();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [cmd, payload] = invokeMock.mock.calls[0] as unknown as [string, { events: Record<string, unknown>[] }];
    expect(cmd).toBe("activity_record");
    expect(payload.events.map((e) => e.kind)).toEqual(["view", "shortcut"]);
    expect(typeof payload.events[0].ts).toBe("string");
  });
});
