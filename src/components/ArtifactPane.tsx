import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { ARTIFACT_IFRAME_SANDBOX, artifactsTabUrl, isHtmlArtifact, isStaleArtifact } from "../lib/artifacts";
import { timeAgo } from "../lib/timeAgo";
import { toast } from "../lib/toast";
import type { PrArtifact } from "../lib/types";
import { Markdown } from "./Markdown";

export function ArtifactPane({
  artifacts,
  initial,
  prUrl,
  head,
  onClose,
}: {
  artifacts: PrArtifact[];
  initial?: number | null;
  prUrl: string | null;
  head: string | null;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<number | null>(initial ?? artifacts[0]?.number ?? null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const artifact = artifacts.find((a) => a.number === selected) ?? artifacts[0];
  if (!artifact) return null;
  const stale = isStaleArtifact(artifact, head);
  return (
    <>
      <div className="quick-view-backdrop" onClick={onClose} />
      <aside className="file-view-pane quick-view-expanded explainer-pane" aria-label={`Artifact ${artifact.name}`}>
        <div className="file-view-pane-header">
          {artifacts.length > 1 ? (
            <select
              className="select"
              aria-label="Artifact"
              value={artifact.number}
              onChange={(e) => setSelected(Number(e.target.value))}
            >
              {artifacts.map((a) => (
                <option key={a.number} value={a.number}>
                  {a.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="file-path">{artifact.name}</span>
          )}
          <span className="muted">
            {artifact.author ?? "unknown"}
            {artifact.updated_at && ` · ${timeAgo(artifact.updated_at)}`}
          </span>
          {stale && (
            <span className="artifact-badge artifact-badge-stale" title={`For commit ${artifact.commit_oid}`}>
              earlier commit
            </span>
          )}
          {prUrl && (
            <button
              className="btn btn-sm"
              onClick={() => void api.openUrl(artifactsTabUrl(prUrl)).catch((e) => toast.error(String(e)))}
            >
              Open on GitHub
            </button>
          )}
          <button className="btn-icon" title="Close (Esc)" onClick={onClose}>
            ✕
          </button>
        </div>
        {isHtmlArtifact(artifact) ? (
          <iframe
            key={artifact.number}
            className="explainer-frame"
            title={artifact.name}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            srcDoc={artifact.body}
          />
        ) : (
          <div className="artifact-markdown">
            <Markdown source={artifact.body} />
          </div>
        )}
      </aside>
    </>
  );
}
