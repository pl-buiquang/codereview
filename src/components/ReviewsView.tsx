import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, pickJsonFile } from "../lib/api";
import { toast } from "../lib/toast";
import { confirmDialog } from "../lib/confirm";
import { timeAgo } from "../lib/timeAgo";
import { githubPrUrl } from "../lib/githubUrl";
import { useUIStore } from "../store";
import type { ReviewSummary } from "../lib/types";
import { statusLabel, statusBadgeClass } from "../lib/status";
import { OpenPrButton } from "./OpenPrButton";
import { Icon } from "./icons";
import { FilterList, FilterRail } from "./RailFilters";

type SortKey = "modified" | "created" | "comments" | "title";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "modified", label: "Last modified" },
  { key: "created", label: "Recently created" },
  { key: "comments", label: "Most comments" },
  { key: "title", label: "Title (A–Z)" },
];

// Filter axes derived from each review. `key` is matched against the value the
// extractor returns; `label` is what the sidebar shows.
const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  published_pending: "Pending on GitHub",
  published: "Pushed",
};
const ORIGIN_LABELS: Record<string, string> = { github_pr: "GitHub", local: "Local" };
const VERDICT_LABELS: Record<string, string> = {
  approve: "Approve",
  request_changes: "Request changes",
  comment: "Comment",
  none: "No verdict",
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ONE_MONTH_MS = 30 * DAY_MS;

type AgeKey = "week" | "month" | "older1m" | "older3m";
const AGE_ORDER: AgeKey[] = ["week", "month", "older1m", "older3m"];
const AGE_LABELS: Record<AgeKey, string> = {
  week: "Last 7 days",
  month: "7–30 days ago",
  older1m: "1–3 months ago",
  older3m: "Older than 3 months",
};

function ageMs(r: ReviewSummary, now: number) {
  return now - Date.parse(r.review.updated_at);
}
function ageOf(r: ReviewSummary, now: number): AgeKey {
  const age = ageMs(r, now);
  if (age < 7 * DAY_MS) return "week";
  if (age < ONE_MONTH_MS) return "month";
  if (age < 90 * DAY_MS) return "older1m";
  return "older3m";
}

function plural(n: number) {
  return `${n} review${n === 1 ? "" : "s"}`;
}

function statusOf(r: ReviewSummary) {
  return r.review.status;
}
function originOf(r: ReviewSummary) {
  return r.target.kind;
}
function repoOf(r: ReviewSummary) {
  return r.repo_label;
}
function verdictOf(r: ReviewSummary) {
  return r.review.event ?? "none";
}

function prUrlFor(r: ReviewSummary): string | null {
  if (r.target.kind !== "github_pr" || r.target.github_pr_number == null) return null;
  const parts = r.repo_label.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return githubPrUrl(parts[0], parts[1], r.target.github_pr_number);
}

export function ReviewsView() {
  const queryClient = useQueryClient();
  const openReview = useUIStore((s) => s.openReview);

  const reviewsQuery = useQuery({ queryKey: ["reviews", null], queryFn: () => api.listReviews(null), refetchOnWindowFocus: true });

  const deleteReview = useMutation({
    mutationFn: (id: number) => api.deleteReview(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      queryClient.invalidateQueries({ queryKey: ["target-reviews"] });
    },
    onError: (e) => toast.error(`Could not delete review:\n${String(e)}`),
  });

  const batchDelete = useMutation({
    mutationFn: async ({
      find,
      message,
      none,
    }: {
      find: () => number[] | Promise<number[]>;
      message: (count: number) => string;
      none: string;
    }): Promise<{ deleted: number; asked: number; none: string } | null> => {
      const ids = await find();
      if (ids.length === 0) return { deleted: 0, asked: 0, none };
      const ok = await confirmDialog({
        title: "Clean up reviews",
        message: message(ids.length),
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return null;
      return { deleted: await api.deleteReviews(ids), asked: ids.length, none };
    },
    onSuccess: (res) => {
      if (res == null) return;
      const { deleted, asked, none } = res;
      if (deleted > 0) {
        queryClient.invalidateQueries({ queryKey: ["reviews"] });
        queryClient.invalidateQueries({ queryKey: ["target-reviews"] });
      }
      if (asked === 0) {
        toast.info(none);
        return;
      }
      const skipped = asked - deleted;
      toast.info(`Deleted ${plural(deleted)}${skipped > 0 ? ` (${skipped} skipped)` : ""}`);
    },
    onError: (e) => toast.error(`Clean up failed:\n${String(e)}`),
  });

  const cleanUpClosedPrs = () =>
    batchDelete.mutate({
      find: () => api.findClosedPrReviews(),
      message: (n) => `Delete ${plural(n)} of merged or closed PRs, including drafts?`,
      none: "No reviews of merged or closed PRs",
    });

  const cleanUpOldLocal = () => {
    const now = Date.now();
    batchDelete.mutate({
      find: () =>
        (reviewsQuery.data ?? [])
          .filter(
            (r) =>
              r.target.kind === "local" &&
              r.review.status !== "published_pending" &&
              ageMs(r, now) >= ONE_MONTH_MS,
          )
          .map((r) => r.review.id),
      message: (n) => `Delete ${plural(n)} of local branches not modified for over a month, including drafts?`,
      none: "No local reviews older than 1 month",
    });
  };

  const importReview = useMutation({
    mutationFn: async () => {
      const path = await pickJsonFile();
      if (!path) return null;
      return api.importReview(path);
    },
    onSuccess: (review) => {
      if (!review) return;
      queryClient.invalidateQueries({ queryKey: ["reviews"] });
      toast.info("Review imported");
      openReview(review.id);
    },
    onError: (e) => toast.error(`Import failed:\n${String(e)}`),
  });

  const [sort, setSort] = useState<SortKey>("modified");
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [originFilter, setOriginFilter] = useState<string | null>(null);
  const [repoFilter, setRepoFilter] = useState<string | null>(null);
  const [verdictFilter, setVerdictFilter] = useState<string | null>(null);
  const [ageFilter, setAgeFilter] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [anchor, setAnchor] = useState<number | null>(null);

  const all = reviewsQuery.data ?? [];
  const now = useMemo(() => Date.now(), [all]);

  useEffect(() => {
    const ids = new Set(all.map((r) => r.review.id));
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [all]);

  const { statusEntries, originEntries, repoEntries, verdictEntries, ageEntries } = useMemo(() => {
    const tally = (get: (r: ReviewSummary) => string, labels?: Record<string, string>) => {
      const m = new Map<string, number>();
      for (const r of all) {
        const k = get(r);
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      const label = (k: string) => labels?.[k] ?? k;
      return [...m.entries()].sort((a, b) => b[1] - a[1] || label(a[0]).localeCompare(label(b[0])));
    };
    return {
      statusEntries: tally(statusOf, STATUS_LABELS),
      originEntries: tally(originOf, ORIGIN_LABELS),
      repoEntries: tally(repoOf),
      verdictEntries: tally(verdictOf, VERDICT_LABELS),
      ageEntries: (() => {
        const m = new Map<AgeKey, number>();
        for (const r of all) {
          const k = ageOf(r, now);
          m.set(k, (m.get(k) ?? 0) + 1);
        }
        return AGE_ORDER.filter((k) => m.has(k)).map((k): [string, number] => [k, m.get(k)!]);
      })(),
    };
  }, [all, now]);

  const filtered = useMemo(() => {
    const rows = all.filter((r) => {
      if (statusFilter && statusOf(r) !== statusFilter) return false;
      if (originFilter && originOf(r) !== originFilter) return false;
      if (repoFilter && repoOf(r) !== repoFilter) return false;
      if (verdictFilter && verdictOf(r) !== verdictFilter) return false;
      if (ageFilter && ageOf(r, now) !== ageFilter) return false;
      return true;
    });
    const sorted = [...rows];
    sorted.sort((a, b) => {
      switch (sort) {
        case "created":
          return b.review.created_at.localeCompare(a.review.created_at);
        case "comments":
          return b.comment_count - a.comment_count || b.review.updated_at.localeCompare(a.review.updated_at);
        case "title":
          return a.target.title.localeCompare(b.target.title);
        case "modified":
        default:
          return b.review.updated_at.localeCompare(a.review.updated_at);
      }
    });
    return sorted;
  }, [all, now, statusFilter, originFilter, repoFilter, verdictFilter, ageFilter, sort]);

  const visibleSelected = filtered.filter((r) => selected.has(r.review.id)).map((r) => r.review.id);
  const allVisibleSelected = filtered.length > 0 && visibleSelected.length === filtered.length;

  const toggleRow = (index: number, shift: boolean) => {
    const id = filtered[index].review.id;
    const anchorIndex = anchor == null ? -1 : filtered.findIndex((r) => r.review.id === anchor);
    setSelected((prev) => {
      const next = new Set(prev);
      if (shift && anchorIndex >= 0) {
        const [from, to] = anchorIndex < index ? [anchorIndex, index] : [index, anchorIndex];
        const on = prev.has(anchor!);
        for (const r of filtered.slice(from, to + 1)) {
          if (on) next.add(r.review.id);
          else next.delete(r.review.id);
        }
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (!shift || anchorIndex < 0) setAnchor(id);
  };

  const toggleAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of filtered) {
        if (allVisibleSelected) next.delete(r.review.id);
        else next.add(r.review.id);
      }
      return next;
    });
  };

  const deleteSelected = () => {
    const ids = visibleSelected;
    batchDelete.mutate({
      find: () => ids,
      message: (n) => `Delete ${n === 1 ? "the selected review" : `the ${n} selected reviews`} and all their comments?`,
      none: "Nothing selected",
    });
  };

  return (
    <section className="cr-main">
      <header className="cr-pagehead">
        <div>
          <h1 className="cr-h1">Reviews</h1>
          <p className="cr-sub">
            {reviewsQuery.isLoading
              ? "Loading…"
              : `${filtered.length}${filtered.length !== all.length ? ` of ${all.length}` : ""} review${
                  all.length === 1 && filtered.length === 1 ? "" : "s"
                }`}
          </p>
        </div>
        <div className="cr-spacer" />
        <CleanUpButton
          busy={batchDelete.isPending}
          onClosedPrs={cleanUpClosedPrs}
          onOldLocal={cleanUpOldLocal}
        />
        <button
          className="btn btn-sm"
          title="Import a review from a JSON file"
          disabled={importReview.isPending}
          onClick={() => importReview.mutate()}
        >
          <Icon name="upload" size={14} />
          Import
        </button>
        <label className="sort-control">
          Sort
          <select className="sort-select" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </header>

      <div className="inbox-layout">
        <FilterRail id="reviews">
          <FilterList
            title="Status"
            entries={statusEntries}
            selected={statusFilter}
            onSelect={setStatusFilter}
            renderLabel={(k) => <span className="lbl">{STATUS_LABELS[k] ?? k}</span>}
          />
          <FilterList
            title="Origin"
            entries={originEntries}
            selected={originFilter}
            onSelect={setOriginFilter}
            renderLabel={(k) => <span className="lbl">{ORIGIN_LABELS[k] ?? k}</span>}
          />
          <FilterList title="Repositories" entries={repoEntries} selected={repoFilter} onSelect={setRepoFilter} ident />
          <FilterList
            title="Verdict"
            entries={verdictEntries}
            selected={verdictFilter}
            onSelect={setVerdictFilter}
            renderLabel={(k) => <span className="lbl">{VERDICT_LABELS[k] ?? k}</span>}
          />
          <FilterList
            title="Last modified"
            entries={ageEntries}
            selected={ageFilter}
            onSelect={setAgeFilter}
            renderLabel={(k) => <span className="lbl">{AGE_LABELS[k as AgeKey] ?? k}</span>}
          />
        </FilterRail>

        <div className="cr-list">
          {filtered.length > 0 && (
            <div className="rev-selbar">
              <label className="rev-selbar-all">
                <SelectAllBox
                  checked={allVisibleSelected}
                  indeterminate={visibleSelected.length > 0 && !allVisibleSelected}
                  onToggle={toggleAllVisible}
                />
                {visibleSelected.length > 0 ? `${visibleSelected.length} selected` : "Select all"}
              </label>
              {visibleSelected.length > 0 && (
                <>
                  <button className="btn btn-sm btn-danger" disabled={batchDelete.isPending} onClick={deleteSelected}>
                    <Icon name="trash" size={13} /> Delete selected ({visibleSelected.length})
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>
                    Clear
                  </button>
                </>
              )}
            </div>
          )}
          {reviewsQuery.isLoading && <p className="muted">Loading…</p>}
          {reviewsQuery.isError && <p className="error">Could not load reviews: {String(reviewsQuery.error)}</p>}
          {!reviewsQuery.isLoading && all.length === 0 && (
            <p className="muted">No reviews yet. Start one from a repository or the inbox.</p>
          )}
          {!reviewsQuery.isLoading && all.length > 0 && filtered.length === 0 && (
            <p className="muted">No reviews match the current filters.</p>
          )}
          {filtered.map((r, i) => (
            <ReviewRow
              key={r.review.id}
              summary={r}
              selected={selected.has(r.review.id)}
              onToggleSelect={(shift) => toggleRow(i, shift)}
              prUrl={prUrlFor(r)}
              onOpen={() => openReview(r.review.id)}
              onDelete={async () => {
                if (
                  await confirmDialog({
                    title: "Delete review",
                    message: "Delete this review and all its comments?",
                    confirmLabel: "Delete",
                    danger: true,
                  })
                )
                  deleteReview.mutate(r.review.id);
              }}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function CleanUpButton({
  busy,
  onClosedPrs,
  onOldLocal,
}: {
  busy: boolean;
  onClosedPrs: () => void;
  onOldLocal: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={ref} className="btn-split">
      <button className="btn btn-sm" title="Delete reviews of merged or closed PRs" disabled={busy} onClick={onClosedPrs}>
        <Icon name="archive" size={14} />
        {busy ? "Checking…" : "Clean up"}
      </button>
      <button
        className="btn btn-sm"
        disabled={busy}
        title="More clean up options"
        aria-label="More clean up options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="chev" size={11} />
      </button>
      {open && (
        <div className="btn-split-menu card" role="menu">
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onClosedPrs();
            }}
          >
            Merged or closed PRs
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onOldLocal();
            }}
          >
            Local reviews older than 1 month
          </button>
        </div>
      )}
    </div>
  );
}

function SelectAllBox({
  checked,
  indeterminate,
  onToggle,
}: {
  checked: boolean;
  indeterminate: boolean;
  onToggle: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" aria-label="Select all visible reviews" checked={checked} onChange={onToggle} />;
}

function ReviewRow({
  summary,
  selected,
  onToggleSelect,
  prUrl,
  onOpen,
  onDelete,
}: {
  summary: ReviewSummary;
  selected: boolean;
  onToggleSelect: (shift: boolean) => void;
  prUrl: string | null;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const { review, target, repo_label, comment_count } = summary;
  const kindLabel = target.kind === "github_pr" ? `PR #${target.github_pr_number}` : "local";
  return (
    <div className={`card rev-row${selected ? " selected" : ""}`} onClick={onOpen}>
      <input
        type="checkbox"
        className="rev-check"
        aria-label={`Select review ${target.title}`}
        checked={selected}
        readOnly
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect(e.shiftKey);
        }}
      />
      <div className="rev-main">
        <span className="rev-title">{target.title}</span>
        <div className="rev-meta">
          <span className="ident">{repo_label}</span>
          <span className="sep">{kindLabel}</span>
          <span className="sep">
            {comment_count} comment{comment_count === 1 ? "" : "s"}
          </span>
          {review.event && <span className="sep">{review.event}</span>}
          <span className="sep">updated {timeAgo(review.updated_at)}</span>
        </div>
      </div>
      {prUrl && <OpenPrButton url={prUrl} size="xs" />}
      <span className={`badge ${statusBadgeClass(review.status)}`}>
        {statusLabel(review.status)}
      </span>
      <button
        className="btn-icon"
        title="Delete review"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  );
}
