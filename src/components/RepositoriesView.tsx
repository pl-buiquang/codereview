import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, pickFolder } from "../lib/api";
import { toast } from "../lib/toast";
import { confirmDialog } from "../lib/confirm";
import { repoLabel, repoDisplayName } from "../lib/repoLabel";
import { useUIStore } from "../store";
import type { Repository } from "../lib/types";
import { Icon } from "./icons";
import { useSettingsStore, parseRepoBasePaths } from "../lib/settings";
import { FilterRail, MultiFilterList } from "./RailFilters";
import { TagFilter } from "./TagFilter";
import { useSetRepoWatch } from "../lib/repoWatch";

const NO_ORG = "__none__";

function countBy(keys: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function RepoTags({ repo, knownTags, onAdd, onRemove }: {
  repo: Repository;
  knownTags: string[];
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const listId = `repo-tags-${repo.id}`;
  const commit = () => {
    const tag = draft.trim();
    if (tag && !repo.tags.includes(tag)) onAdd(tag);
    setDraft("");
    setAdding(false);
  };
  return (
    <div className="repo-row-tags" onClick={(e) => e.stopPropagation()}>
      {repo.tags.map((tag) => (
        <span key={tag} className="tag-chip">
          {tag}
          <button className="btn-icon" title={`Remove tag ${tag}`} onClick={() => onRemove(tag)}>
            <Icon name="x" size={10} />
          </button>
        </span>
      ))}
      {adding ? (
        <>
          <input
            className="input repo-tag-input"
            list={listId}
            autoFocus
            placeholder="tag"
            aria-label={`Add tag to ${repoLabel(repo)}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              else if (e.key === "Escape") {
                setDraft("");
                setAdding(false);
              }
            }}
          />
          <datalist id={listId}>
            {knownTags
              .filter((t) => !repo.tags.includes(t))
              .map((t) => (
                <option key={t} value={t} />
              ))}
          </datalist>
        </>
      ) : (
        <button className="btn btn-sm btn-ghost" title="Add a tag" onClick={() => setAdding(true)}>
          <Icon name="plus" size={11} /> tag
        </button>
      )}
    </div>
  );
}

export function RepositoriesView() {
  const queryClient = useQueryClient();
  const openRepo = useUIStore((s) => s.openRepo);
  const forgetRepo = useUIStore((s) => s.forgetRepo);
  const repoBasePaths = useSettingsStore((s) => s.repoBasePaths);
  const [search, setSearch] = useState("");
  const [orgFilter, setOrgFilter] = useState<string[]>([]);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [untaggedOnly, setUntaggedOnly] = useState(false);

  const reposQuery = useQuery({
    queryKey: ["repositories"],
    queryFn: api.listRepositories,
  });

  const addRepo = useMutation({
    mutationFn: async () => {
      const path = await pickFolder();
      if (!path) return null;
      return api.addRepository(path);
    },
    onSuccess: (repo) => {
      if (repo) {
        // Seed the cache before opening the repo: App's cleanup effect forgets
        // repos whose id isn't in ["repositories"], so the new repo would be
        // dropped if we opened it against the stale (pre-refetch) list.
        queryClient.setQueryData<Repository[]>(["repositories"], (old) =>
          old ? (old.some((r) => r.id === repo.id) ? old : [...old, repo]) : [repo],
        );
        openRepo(repo.id);
      }
      queryClient.invalidateQueries({ queryKey: ["repositories"] });
    },
    onError: (err) => toast.error(`Could not add repository:\n${String(err)}`),
  });

  const removeRepo = useMutation({
    mutationFn: (id: number) => api.removeRepository(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: ["repositories"] });
      forgetRepo(id);
    },
  });

  const linkPath = useMutation({
    mutationFn: async (repoId: number) => {
      const path = await pickFolder();
      if (!path) return null;
      return api.linkLocalPath(repoId, path);
    },
    onSuccess: (repo) => {
      if (repo) {
        queryClient.invalidateQueries({ queryKey: ["repositories"] });
        toast.info(`Linked local clone for ${repoLabel(repo)}`);
      }
    },
    onError: (err) => toast.error(`Could not link path:\n${String(err)}`),
  });

  const autoLink = useMutation({
    mutationFn: () => api.autoLinkRepos(parseRepoBasePaths(repoBasePaths)),
    onSuccess: (count) => {
      queryClient.invalidateQueries({ queryKey: ["repositories"] });
      toast.info(count > 0 ? `Auto-linked ${count} repo${count === 1 ? "" : "s"}` : "No new repos to auto-link");
    },
    onError: (err) => toast.error(`Auto-link failed:\n${String(err)}`),
  });

  const addTag = useMutation({
    mutationFn: ({ id, tag }: { id: number; tag: string }) => api.addRepositoryTag(id, tag),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["repositories"] }),
    onError: (err) => toast.error(`Could not add tag:\n${String(err)}`),
  });

  const removeTag = useMutation({
    mutationFn: ({ id, tag }: { id: number; tag: string }) => api.removeRepositoryTag(id, tag),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["repositories"] }),
    onError: (err) => toast.error(`Could not remove tag:\n${String(err)}`),
  });

  const setWatch = useSetRepoWatch();

  const repos = useMemo(() => reposQuery.data ?? [], [reposQuery.data]);
  const hasRemoteOnly = repos.some((r) => !r.local_path);
  const needle = search.trim().toLowerCase();
  const orgOf = (r: Repository) => r.remote_owner || NO_ORG;
  const orgEntries = useMemo(() => countBy(repos.map(orgOf)), [repos]);
  const tagEntries = useMemo(() => countBy(repos.flatMap((r) => r.tags)), [repos]);
  const knownTags = useMemo(() => tagEntries.map(([t]) => t).sort(), [tagEntries]);
  const untaggedCount = repos.filter((r) => r.tags.length === 0).length;
  const effOrgs = orgFilter.filter((o) => orgEntries.some(([k]) => k === o));
  const effTags = tagFilter.filter((t) => knownTags.includes(t));
  const visibleRepos = repos.filter((r) => {
    if (needle && !`${repoDisplayName(r)} ${repoLabel(r)}`.toLowerCase().includes(needle)) return false;
    if (effOrgs.length > 0 && !effOrgs.includes(orgOf(r))) return false;
    if (effTags.length > 0 || untaggedOnly) {
      const byTag = effTags.some((t) => r.tags.includes(t));
      const byUntagged = untaggedOnly && r.tags.length === 0;
      if (!byTag && !byUntagged) return false;
    }
    return true;
  });
  const watchable = visibleRepos.filter((r) => r.remote_owner && r.remote_name);
  const toWatch = watchable.filter((r) => !r.watch_open_prs).map((r) => r.id);
  const toUnwatch = watchable.filter((r) => r.watch_open_prs).map((r) => r.id);

  return (
    <section className="cr-main">
      <header className="cr-pagehead">
        <div>
          <h1 className="cr-h1">Repositories</h1>
          {repos.length > 0 && (
            <p className="cr-sub">
              {visibleRepos.length}
              {visibleRepos.length !== repos.length ? ` of ${repos.length}` : ""} repositor
              {repos.length === 1 ? "y" : "ies"}
            </p>
          )}
        </div>
        <div className="cr-spacer" />
        {repos.length > 0 && (
          <input
            type="search"
            className="input archive-search repo-search"
            aria-label="Search repositories"
            placeholder="Search repositories by name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
          />
        )}
        {watchable.length > 0 && (
          <div className="repo-watch-bulk" role="group" aria-label="Watch open PRs of the listed repositories">
            <button
              className="btn"
              disabled={toWatch.length === 0 || setWatch.isPending}
              onClick={() => setWatch.mutate({ ids: toWatch, on: true })}
              title="Watch the open PRs of every listed repository: they show in the Inbox as unrequested"
            >
              <Icon name="eye" size={12} /> Watch all
            </button>
            <button
              className="btn"
              disabled={toUnwatch.length === 0 || setWatch.isPending}
              onClick={() => setWatch.mutate({ ids: toUnwatch, on: false })}
              title="Stop watching the open PRs of every listed repository"
            >
              Unwatch all
            </button>
          </div>
        )}
        {hasRemoteOnly && (
          <button
            className="btn"
            onClick={() => autoLink.mutate()}
            disabled={autoLink.isPending}
            title="Scan base paths and link local clones to remote-only repos"
          >
            {autoLink.isPending ? "Scanning…" : "Auto-link"}
          </button>
        )}
        <button className="btn btn-primary" onClick={() => addRepo.mutate()} disabled={addRepo.isPending}>
          <Icon name="plus" size={13} /> {addRepo.isPending ? "Adding…" : "Add repo"}
        </button>
      </header>

      <div className="inbox-layout">
        <FilterRail id="repositories">
          <MultiFilterList
            title="Organization"
            entries={orgEntries}
            selected={effOrgs}
            onChange={setOrgFilter}
            renderLabel={(k) => <span className="lbl">{k === NO_ORG ? "No organization" : k}</span>}
          />
          <TagFilter
            tags={tagEntries}
            selected={effTags}
            onChange={setTagFilter}
            untagged={{ on: untaggedOnly, count: untaggedCount, onChange: setUntaggedOnly }}
          />
        </FilterRail>
        <nav className="cr-list">
          {reposQuery.isLoading && <p className="muted">Loading…</p>}
          {!reposQuery.isLoading && repos.length === 0 && (
            <p className="muted">No repositories yet. Add a local git repo to start.</p>
          )}
          {needle && repos.length > 0 && visibleRepos.length === 0 && (
            <p className="muted">No repositories match “{search.trim()}”.</p>
          )}
          {(effOrgs.length > 0 || effTags.length > 0 || untaggedOnly) && repos.length > 0 && visibleRepos.length === 0 && !needle && (
            <p className="muted">No repositories match the current filters.</p>
          )}
          {visibleRepos.map((repo) => (
            <div key={repo.id} className="card repo-row" onClick={() => openRepo(repo.id)}>
              <span className="repo-row-icon">
                <Icon name="repo" size={16} />
              </span>
              <div className="repo-row-main">
                <span className="repo-row-name" title={repoLabel(repo)}>
                  {repoDisplayName(repo)}
                </span>
                <span className="repo-row-path" title={repo.local_path ?? undefined}>
                  {repo.local_path ?? <em className="muted">No local clone</em>}
                </span>
              </div>
              <RepoTags
                repo={repo}
                knownTags={knownTags}
                onAdd={(tag) => addTag.mutate({ id: repo.id, tag })}
                onRemove={(tag) => removeTag.mutate({ id: repo.id, tag })}
              />
              {!repo.local_path && (
                <button
                  className="btn btn-sm"
                  title="Link a local clone for this repo"
                  onClick={(e) => {
                    e.stopPropagation();
                    linkPath.mutate(repo.id);
                  }}
                >
                  Link
                </button>
              )}
              {repo.remote_owner && repo.remote_name && (
                <label
                  className="cr-switch repo-row-watch"
                  title="Show this repo's open PRs in the Inbox as unrequested, even when nobody requested your review"
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`Watch open PRs of ${repoLabel(repo)}`}
                    checked={repo.watch_open_prs}
                    disabled={setWatch.isPending}
                    onChange={(e) => setWatch.mutate({ ids: [repo.id], on: e.target.checked })}
                  />
                  <span className="cr-switch-track" aria-hidden />
                  <span>Watch</span>
                </label>
              )}
              <button
                className="btn-icon"
                title="Remove repository"
                onClick={async (e) => {
                  e.stopPropagation();
                  if (
                    await confirmDialog({
                      title: "Remove repository",
                      message: `Remove ${repoLabel(repo)} from codereview?`,
                      confirmLabel: "Remove",
                      danger: true,
                    })
                  ) {
                    removeRepo.mutate(repo.id);
                  }
                }}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          ))}
        </nav>
      </div>
    </section>
  );
}
