import type { MouseEvent } from "react";
import { api } from "../lib/api";
import type { BlameRepo } from "../lib/blame";
import { handleDeepLinkAction } from "../lib/deepLink";
import { githubPrUrl } from "../lib/githubUrl";
import { toast } from "../lib/toast";
import { useUIStore } from "../store";
import { Icon } from "./icons";

export function CommitLinks({
  repo,
  sha,
  prNumber,
}: {
  repo: BlameRepo;
  sha: string;
  prNumber: number | null;
}) {
  const focusGraph = useUIStore((s) => s.focusGraph);
  const { owner, name } = repo;
  const openPr = (e: MouseEvent) => {
    e.stopPropagation();
    if (prNumber == null || !owner || !name) return;
    if (e.metaKey || e.ctrlKey) {
      handleDeepLinkAction({ kind: "openPr", owner, name, number: prNumber }).catch((err) =>
        toast.error(`Could not open #${prNumber}: ${String(err)}`),
      );
      return;
    }
    api.openUrl(githubPrUrl(owner, name, prNumber)).catch((err) =>
      toast.error(`Could not open #${prNumber}: ${String(err)}`),
    );
  };
  return (
    <span className="commit-links">
      {prNumber != null && owner && name && (
        <button
          type="button"
          className="commit-link commit-pr-link"
          title={`Open #${prNumber} on GitHub (⌘-click: open as a review)`}
          onClick={openPr}
        >
          #{prNumber}
        </button>
      )}
      <button
        type="button"
        className="commit-link commit-graph-link"
        title={`Show ${sha.slice(0, 7)} in the repository graph`}
        aria-label="Show in the repository graph"
        onClick={(e) => {
          e.stopPropagation();
          focusGraph({ repoId: repo.repoId, ref: null, worktree: null, sha });
        }}
      >
        <Icon name="commit" size={12} />
      </button>
    </span>
  );
}
