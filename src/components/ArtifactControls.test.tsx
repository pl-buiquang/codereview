import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BoardMeta } from "../lib/types";

const ghArtifactsSettings = vi.fn();
const setSync = vi.fn();
const push = vi.fn();
vi.mock("../lib/api", () => ({
  api: {
    ghArtifactsSettings: () => ghArtifactsSettings(),
    boardMetaSetArtifactSync: (...a: unknown[]) => setSync(...a),
    boardMetaPushArtifact: (...a: unknown[]) => push(...a),
  },
}));

import { MetaArtifactSync, artifactSyncTitle } from "./ArtifactControls";

const meta = (over: Partial<BoardMeta>): BoardMeta => ({
  id: 9,
  card_id: "PR_1",
  kind: "file",
  value: "/notes/report.html",
  tag: null,
  label: null,
  cwd: null,
  created_at: "",
  ...over,
});

function mount(m: BoardMeta, cardType: "pr" | "issue" = "pr") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MetaArtifactSync meta={m} cardType={cardType} />
    </QueryClientProvider>,
  );
}

describe("MetaArtifactSync", () => {
  beforeEach(() => {
    ghArtifactsSettings.mockReset().mockResolvedValue({ enabled: true });
    setSync.mockReset().mockResolvedValue(meta({}));
    push.mockReset().mockResolvedValue(meta({}));
  });

  it("flags an unsynced file", async () => {
    mount(meta({}));
    await userEvent.click(await screen.findByTitle(/Sync to a GitHub PR artifact/));
    expect(setSync).toHaveBeenCalledWith(9, true);
  });

  it("pushes or stops a synced file", async () => {
    mount(meta({ gh_artifact_name: "Report", gh_artifact_pushed_at: new Date().toISOString() }));
    await userEvent.click(await screen.findByTitle("Push to GitHub now"));
    expect(push).toHaveBeenCalledWith(9);
    await userEvent.click(screen.getByTitle(/Stop syncing/));
    expect(setSync).toHaveBeenCalledWith(9, false);
  });

  it("renders nothing for issue cards or when the feature is off", async () => {
    const view = mount(meta({}), "issue");
    await new Promise((r) => setTimeout(r, 0));
    expect(view.container.innerHTML).toBe("");
    view.unmount();
    ghArtifactsSettings.mockResolvedValue({ enabled: false });
    const off = mount(meta({}));
    await new Promise((r) => setTimeout(r, 0));
    expect(off.container.innerHTML).toBe("");
  });

  it("titles the sync state", () => {
    expect(artifactSyncTitle(meta({ gh_artifact_name: "R", gh_artifact_error: "HTTP 403" }))).toBe(
      "Artifact “R”: HTTP 403",
    );
    expect(artifactSyncTitle(meta({ gh_artifact_name: "R" }))).toBe("Synced as artifact “R”, not pushed yet");
  });
});
