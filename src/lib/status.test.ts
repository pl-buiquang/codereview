import { describe, it, expect } from "vitest";

import { statusLabel, statusBadgeClass } from "./status";

describe("statusLabel", () => {
  it("passes draft through unchanged", () => {
    expect(statusLabel("draft")).toBe("draft");
  });

  it("renders a friendly label for the pending status", () => {
    expect(statusLabel("published_pending")).toBe("pending on GitHub");
  });
});

describe("statusBadgeClass", () => {
  it("maps each status to its badge modifier", () => {
    expect(statusBadgeClass("draft")).toBe("badge-draft");
    expect(statusBadgeClass("published_pending")).toBe("badge-pending");
  });
});
