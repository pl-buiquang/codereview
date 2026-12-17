import { describe, it, expect } from "vitest";
import { artifactsTabUrl, canSyncAsArtifact, isStaleArtifact, pushedNames } from "./artifacts";
import type { BoardMeta, PrArtifact } from "./types";

const meta = (over: Partial<BoardMeta>): BoardMeta => ({
  id: 1,
  card_id: "PR_1",
  kind: "file",
  value: "/notes/plan.md",
  tag: null,
  label: null,
  cwd: null,
  created_at: "",
  ...over,
});

const art = (commit_oid: string | null): PrArtifact => ({
  number: 1,
  name: "A",
  type: "generic",
  body: "",
  commit_oid,
  author: null,
  updated_by: null,
  created_at: null,
  updated_at: null,
});

describe("artifacts helpers", () => {
  it("flags artifacts tied to another commit only", () => {
    expect(isStaleArtifact(art("a"), "b")).toBe(true);
    expect(isStaleArtifact(art("a"), "a")).toBe(false);
    expect(isStaleArtifact(art(null), "a")).toBe(false);
    expect(isStaleArtifact(art("a"), null)).toBe(false);
  });

  it("builds the Artifacts tab URL", () => {
    expect(artifactsTabUrl("https://github.com/acme/widgets/pull/3/")).toBe(
      "https://github.com/acme/widgets/pull/3/artifacts",
    );
  });

  it("syncs only .md/.html files of PR cards", () => {
    expect(canSyncAsArtifact(meta({}), "pr")).toBe(true);
    expect(canSyncAsArtifact(meta({ value: "/x/report.HTML" }), "pr")).toBe(true);
    expect(canSyncAsArtifact(meta({}), "issue")).toBe(false);
    expect(canSyncAsArtifact(meta({ value: "/x/a.txt" }), "pr")).toBe(false);
    expect(canSyncAsArtifact(meta({ kind: "link", value: "https://x/a.md" }), "pr")).toBe(false);
  });

  it("collects the names of flagged rows", () => {
    expect([...pushedNames([meta({ gh_artifact_name: "Plan" }), meta({ id: 2 })])]).toEqual(["Plan"]);
  });
});
