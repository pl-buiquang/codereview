import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { canSyncAsArtifact, useArtifactsEnabled, usePrArtifacts } from "../lib/artifacts";
import { timeAgo } from "../lib/timeAgo";
import { toast } from "../lib/toast";
import type { BoardCard, BoardMeta } from "../lib/types";
import { ArtifactPane } from "./ArtifactPane";
import { ArtifactsBadge } from "./InboxBadges";
import { Icon } from "./icons";

function splitRepo(repo: string): [string, string] {
  const [owner = "", name = ""] = repo.split("/");
  return [owner, name];
}

function CardArtifactsPane({ card, onClose }: { card: BoardCard; onClose: () => void }) {
  const [owner, name] = splitRepo(card.repo);
  const { artifacts } = usePrArtifacts(owner, name, card.number);
  if (artifacts.length === 0) return null;
  return <ArtifactPane artifacts={artifacts} prUrl={card.url || null} head={null} onClose={onClose} />;
}

export function CardArtifactsBadge({ card }: { card: BoardCard }) {
  const [open, setOpen] = useState(false);
  if (card.type !== "pr" || !card.artifact_count) return null;
  return (
    <>
      <ArtifactsBadge count={card.artifact_count} onClick={() => setOpen(true)} />
      {open && <CardArtifactsPane card={card} onClose={() => setOpen(false)} />}
    </>
  );
}

export function artifactSyncTitle(meta: BoardMeta): string {
  const name = meta.gh_artifact_name ?? "";
  if (meta.gh_artifact_error) return `Artifact “${name}”: ${meta.gh_artifact_error}`;
  if (meta.gh_artifact_pushed_at) return `Synced as artifact “${name}”, pushed ${timeAgo(meta.gh_artifact_pushed_at)}`;
  return `Synced as artifact “${name}”, not pushed yet`;
}

export function MetaArtifactSync({ meta, cardType }: { meta: BoardMeta; cardType: "pr" | "issue" | undefined }) {
  const enabled = useArtifactsEnabled();
  const queryClient = useQueryClient();
  const invalidate = () => {
    for (const queryKey of [["board"], ["board-card-for-pr"], ["pr-artifacts"]])
      queryClient.invalidateQueries({ queryKey });
  };
  const onErr = (e: unknown) => {
    toast.error(String(e));
    invalidate();
  };
  const setSync = useMutation({
    mutationFn: (on: boolean) => api.boardMetaSetArtifactSync(meta.id, on),
    onSuccess: invalidate,
    onError: onErr,
  });
  const push = useMutation({
    mutationFn: () => api.boardMetaPushArtifact(meta.id),
    onSuccess: (row) => {
      if (row.gh_artifact_error) toast.error(row.gh_artifact_error);
      invalidate();
    },
    onError: onErr,
  });
  if (!enabled || !canSyncAsArtifact(meta, cardType)) return null;
  const busy = setSync.isPending || push.isPending;

  if (!meta.gh_artifact_name) {
    return (
      <button
        className="btn-icon"
        title="Sync to a GitHub PR artifact (re-pushed when the file changes)"
        disabled={busy}
        onClick={() => setSync.mutate(true)}
      >
        <Icon name="upload" size={12} />
      </button>
    );
  }
  return (
    <span className="board-meta-artifact">
      <span
        className={`artifact-badge${meta.gh_artifact_error ? " artifact-badge-stale" : ""}`}
        title={artifactSyncTitle(meta)}
      >
        <Icon name="upload" size={10} /> {meta.gh_artifact_error ? "error" : "synced"}
      </span>
      <button className="btn-icon" title="Push to GitHub now" disabled={busy} onClick={() => push.mutate()}>
        <Icon name="refresh" size={12} />
      </button>
      <button
        className="btn-icon"
        title="Stop syncing (the GitHub artifact stays)"
        disabled={busy}
        onClick={() => setSync.mutate(false)}
      >
        <Icon name="closed" size={12} />
      </button>
    </span>
  );
}
