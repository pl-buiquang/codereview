import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useRefetchOnActivate } from "../lib/useRefetchOnActivate";
import { toast } from "../lib/toast";
import { confirmDialog } from "../lib/confirm";
import { timeAgo } from "../lib/timeAgo";
import { formatCost, formatTokens, shortModel } from "../lib/usage";
import { isWaiting, useWaitingSessions } from "../lib/sessionCounts";
import { isFailedRun, unseenRunLines, useActiveRoutineRuns, useUnseenRoutineRuns } from "../lib/routines";
import { useAiDisabledReason, useSettingsStore } from "../lib/settings";
import { useUIStore, type SessionsTab } from "../store";
import type { CardSession, AgentSession, RemoteSession, SessionCache, SessionCost, SessionFocusState } from "../lib/types";
import { attachCommand, resumeCommand } from "../lib/sessionCommands";
import { HOST_STATUS_LABEL, hostFilterMatches, isRemote, mergeRemoteSessions, remoteKey, sshAttach, type HostFilter } from "../lib/remoteSessions";
import { Icon } from "./icons";
import { Markdown } from "./Markdown";
import { RoutinesConfigTab } from "./routines/RoutinesConfigTab";
import { RoutinesRunsTab } from "./routines/RoutinesRunsTab";
import { EvaluationsTab } from "./evaluations/EvaluationsTab";
import { isActiveEval, useShadowEvalEnabled } from "../lib/shadowEval";

const FOCUS_DISABLED_REASON: Record<Exclude<SessionFocusState, "ready">, string> = {
  detached: "No terminal is attached to this tmux session",
  background: "Background session — no terminal",
  no_terminal: "This session has no terminal",
  not_live: "Not running",
};

const DESKTOP_DISABLED_REASON = "Running in Claude Desktop — open it there";

export function isDesktopSession(s: Pick<AgentSession, "entrypoint">): boolean {
  return s.entrypoint === "claude-desktop";
}

export function tildePath(path: string): string {
  return path.replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, "~");
}

export { isWaiting, attachCommand, resumeCommand };

/** The harness ids present in `sessions`, sorted. */
export function harnessIds(sessions: Pick<AgentSession, "harness">[]): string[] {
  return [...new Set(sessions.map((s) => s.harness))].sort();
}

/** Every whitespace-separated word of `q` must appear (case-insensitive) in the session's text. */
export function matchesSessionSearch(s: AgentSession, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    s.name,
    s.original_name,
    s.session_id,
    s.cwd,
    tildePath(s.cwd),
    s.git_branch,
    s.repo,
    ...(s.summaries ?? []).map((sum) => sum.body),
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  return words.every((w) => haystack.includes(w));
}

function TerminalSessions() {
  const historyDays = useSettingsStore((s) => s.sessionHistoryDays);
  const summaryDir = useSettingsStore((s) => s.sessionSummaryDir);
  const defaultTerminal = useSettingsStore((s) => s.defaultTerminal);
  const tmuxTarget = useSettingsStore((s) => s.tmuxTarget);
  const tmuxSessionName = useSettingsStore((s) => s.tmuxSessionName);
  const showDesktop = useSettingsStore((s) => s.showDesktopSessions);
  const setShowDesktop = useSettingsStore((s) => s.setShowDesktopSessions);
  const showBoardCard = useUIStore((s) => s.showBoardCard);
  const homeActive = useUIStore((s) => s.activeTabId === "home");
  const queryClient = useQueryClient();

  const sessionsQuery = useQuery({
    queryKey: ["claude-sessions", historyDays, summaryDir],
    queryFn: () => api.listClaudeSessions(historyDays, summaryDir),
    // The home tab stays mounted (hidden) behind review tabs.
    refetchInterval: homeActive ? 3_000 : false,
    refetchOnWindowFocus: true,
  });
  useRefetchOnActivate(homeActive, sessionsQuery.refetch);
  const liveQuery = useQuery({
    queryKey: ["claude-sessions", 0],
    queryFn: () => api.listClaudeSessions(0, ""),
    enabled: historyDays > 0 && sessionsQuery.data === undefined,
  });
  const snapshot = sessionsQuery.data ?? liveQuery.data;
  const historyLoading = historyDays > 0 && sessionsQuery.isLoading;
  const loading = snapshot === undefined && (sessionsQuery.isLoading || liveQuery.isLoading);
  // Remote hosts are asked apart from the local scan: a slow host never delays the local list.
  const remoteQuery = useQuery({
    queryKey: ["remote-sessions"],
    queryFn: api.listRemoteSessions,
    refetchInterval: homeActive ? 5_000 : false,
    refetchOnWindowFocus: true,
  });
  const cardSessions = snapshot?.card_sessions;

  const focus = useMutation({
    mutationFn: api.focusClaudeSession,
    onError: (e) => toast.error(`Could not focus terminal:\n${String(e)}`),
  });
  const resume = useMutation({
    mutationFn: (s: AgentSession) =>
      api.resumeClaudeSession(s.session_id, s.cwd, s.repo ?? null, defaultTerminal, tmuxTarget, tmuxSessionName, s.harness),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["claude-sessions"] }),
    onError: (e) => toast.error(`Could not resume session:\n${String(e)}`),
  });
  const stop = useMutation({
    mutationFn: api.stopClaudeSession,
    onSuccess: () => {
      toast.info("Background session stopped");
      queryClient.invalidateQueries({ queryKey: ["claude-sessions"] });
    },
    onError: (e) => toast.error(`Could not stop session:\n${String(e)}`),
  });
  const confirmStop = async (s: AgentSession) => {
    if (
      await confirmDialog({
        title: "Stop background session",
        message: `Stop "${s.name ?? s.session_id}"? Its conversation is kept; resume it later with ${attachCommand(s)}.`,
        confirmLabel: "Stop",
        danger: true,
      })
    )
      stop.mutate(s.session_id);
  };

  const cardsBySession = useMemo(() => {
    const m = new Map<string, CardSession[]>();
    for (const link of cardSessions ?? []) {
      m.set(link.session_id, [...(m.get(link.session_id) ?? []), link]);
    }
    return m;
  }, [cardSessions]);

  const { sessions: mergedSessions, down } = useMemo(
    () => mergeRemoteSessions(snapshot?.sessions ?? [], remoteQuery.data ?? []),
    [snapshot, remoteQuery.data],
  );
  const knownHosts = remoteQuery.data ?? [];
  const showHost = knownHosts.length > 0;
  const harnesses = harnessIds(mergedSessions);
  const [harnessFilter, setHarnessFilter] = useState("");
  const [hostFilter, setHostFilter] = useState<HostFilter>("");
  const sessions = mergedSessions.filter(
    (s) => (!harnessFilter || s.harness === harnessFilter) && hostFilterMatches(hostFilter, hostIdOf(s)),
  );
  const shownDown = down.filter((h) => hostFilterMatches(hostFilter, h.host_id));
  const showHarness = harnesses.length > 1;
  const allLive = sessions.filter((s) => s.live);
  const desktopCount = allLive.filter(isDesktopSession).length;
  const live = showDesktop ? allLive : allLive.filter((s) => !isDesktopSession(s));
  const history = sessions.filter((s) => !s.live);
  const [historySearch, setHistorySearch] = useState("");
  const filteredHistory = history.filter((s) => matchesSessionSearch(s, historySearch));
  const filtering = historySearch.trim() !== "";

  const copyText = (text: string, message: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.info(message),
      (e) => toast.error(`Could not copy: ${String(e)}`),
    );
  const copyCommand = (command: string, what: string) => copyText(command, `${what} command copied to clipboard`);

  return (
    <section className="cr-main">
      <header className="cr-pagehead">
        <div>
          <h1 className="cr-h1">Sessions</h1>
          <p className="cr-sub">
            {live.length} live{!showDesktop && desktopCount > 0 && ` (${desktopCount} Desktop hidden)`} · {historyLoading ? "…" : history.length} in the last {historyDays} day{historyDays === 1 ? "" : "s"}
          </p>
        </div>
        {showHost && (
          <select className="input" aria-label="Filter by host" value={hostFilter} onChange={(e) => setHostFilter(e.target.value)}>
            <option value="">All hosts</option>
            <option value="local">This machine</option>
            {knownHosts.map((h) => (
              <option key={h.host_id} value={`host:${h.host_id}`}>
                {h.host_name}
              </option>
            ))}
          </select>
        )}
        {desktopCount > 0 && (
          <label className="input sessions-toggle">
            <input type="checkbox" checked={showDesktop} onChange={(e) => setShowDesktop(e.target.checked)} />
            Show Claude Desktop
          </label>
        )}
        {showHarness && (
          <select
            className="input"
            aria-label="Filter by harness"
            value={harnessFilter}
            onChange={(e) => setHarnessFilter(e.target.value)}
          >
            <option value="">All harnesses</option>
            {harnesses.map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>
        )}
      </header>

      <div className="cr-list sessions-list">
        {loading && <p className="muted">Loading…</p>}
        {sessionsQuery.isError && <p className="muted">Could not list sessions: {String(sessionsQuery.error)}</p>}

        {!loading && (
          <>
            <h2 className="sessions-group-head">Live</h2>
            {live.length === 0 && <p className="muted faint">No running sessions.</p>}
            {shownDown.map((h) => (
              <div key={`down-${h.host_id}`} className="card sessions-card sessions-host-down muted" title={h.error ?? undefined}>
                <span className="badge badge-host">{h.host_name}</span> {HOST_STATUS_LABEL[h.status]}
                {h.error && <span className="faint"> · {h.error}</span>}
              </div>
            ))}
            {live.map((s) => (
              <SessionRow
                key={isRemote(s) ? remoteKey(s) : s.session_id}
                session={s}
                showHarness={showHarness}
                showHost={showHost}
                cards={isRemote(s) ? [] : (cardsBySession.get(s.session_id) ?? [])}
                onShowCard={showBoardCard}
                action={
                  isRemote(s) ? (
                    <CopySshButton session={s} onCopy={copyCommand} />
                  ) : // Focus, attach and stop are only known for Claude sessions.
                  s.harness !== "claude" ? null : (
                    <>
                      {s.kind === "bg" && s.job_id && (
                        <button
                          className="btn btn-sm btn-ghost"
                          disabled={stop.isPending}
                          title={`claude stop ${s.job_id}`}
                          onClick={() => confirmStop(s)}
                        >
                          Stop
                        </button>
                      )}
                      {s.focus === "background" ? (
                        <BackgroundOpenButton
                          session={s}
                          busy={focus.isPending}
                          onFocus={() => focus.mutate(s.session_id)}
                          onCopy={() => copyCommand(attachCommand(s), "Attach")}
                        />
                      ) : (
                        <button
                          className="btn btn-sm"
                          disabled={s.focus !== "ready" || focus.isPending}
                          title={s.focus === "ready" ? "Focus this session's terminal" : isDesktopSession(s) ? DESKTOP_DISABLED_REASON : FOCUS_DISABLED_REASON[s.focus]}
                          onClick={() => focus.mutate(s.session_id)}
                        >
                          <Icon name="terminal" size={13} /> Focus
                        </button>
                      )}
                    </>
                  )
                }
              />
            ))}

            {historyDays > 0 && (
              <h2 className="sessions-group-head">
                History{filtering && ` · ${filteredHistory.length} of ${history.length}`}
              </h2>
            )}
            {historyLoading && <p className="muted">Loading history…</p>}
            {historyDays > 0 && !historyLoading && history.length === 0 && <p className="muted faint">No recent sessions.</p>}
            {historyDays > 0 && history.length > 0 && (
              <input
                type="search"
                className="input archive-search"
                aria-label="Filter history"
                placeholder="Filter history by name, folder, branch, repo, or summary…"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setHistorySearch("");
                }}
              />
            )}
            {filtering && filteredHistory.length === 0 && history.length > 0 && (
              <p className="muted faint">No sessions match “{historySearch.trim()}”.</p>
            )}
            {filteredHistory.map((s) => {
              const cmd = resumeCommand(s);
              const summaryPath = s.summaries?.find((x) => x.path)?.path ?? null;
              return (
                <SessionRow
                  key={isRemote(s) ? remoteKey(s) : s.session_id}
                  session={s}
                  showHarness={showHarness}
                  showHost={showHost}
                  cards={[]}
                  onShowCard={showBoardCard}
                  action={
                    isRemote(s) ? (
                      <CopySshButton session={s} onCopy={copyCommand} />
                    ) : (
                    <>
                    <div className="btn-split">
                      <button
                        className="btn btn-sm"
                        disabled={resume.isPending || cmd === null}
                        title={cmd === null ? `No resume command for harness ${s.harness}` : `Open a new terminal running: ${cmd}`}
                        onClick={() => resume.mutate(s)}
                      >
                        <Icon name="terminal" size={13} /> Resume
                      </button>
                      <button
                        className="btn btn-sm"
                        disabled={cmd === null}
                        title={cmd === null ? `No resume command for harness ${s.harness}` : `Copy: ${cmd}`}
                        aria-label="Copy resume command"
                        onClick={() => cmd && copyCommand(cmd, "Resume")}
                      >
                        <Icon name="copy" size={12} />
                      </button>
                    </div>
                    {summaryPath && (
                      <button
                        className="btn btn-sm"
                        title={`Copy summary path: ${tildePath(summaryPath)}`}
                        aria-label="Copy summary path"
                        onClick={() => copyText(summaryPath, "Summary path copied to clipboard")}
                      >
                        <Icon name="file" size={12} />
                      </button>
                    )}
                    </>
                    )
                  }
                />
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}

/** The only action of a remote session: copy the ssh command that reaches it. */
function CopySshButton({ session: s, onCopy }: { session: RemoteSession; onCopy: (command: string, what: string) => void }) {
  const attach = sshAttach(s);
  const resume = attach.command !== null && attach.kind === "resume";
  return (
    <button
      className="btn btn-sm"
      disabled={attach.command === null}
      title={
        attach.command === null
          ? `Cannot build an ssh command: ${attach.reason}`
          : `${resume ? "Starts a second client on this session. " : ""}Copy: ${attach.command}`
      }
      onClick={() => attach.command && onCopy(attach.command, "ssh attach")}
    >
      <Icon name="copy" size={13} /> {resume ? "Resume (new client)" : "Copy ssh"}
    </button>
  );
}

const hostIdOf = (s: AgentSession | RemoteSession): number | null => (isRemote(s) ? s.host_id : null);

/** Background sessions nobody is attached to: jump to an agent view to open it, else copy attach. */
function BackgroundOpenButton({
  session: s,
  busy,
  onFocus,
  onCopy,
}: {
  session: AgentSession;
  busy: boolean;
  onFocus: () => void;
  onCopy: () => void;
}) {
  const view = s.agent_view;
  if (view?.focus !== "ready") {
    return (
      <button className="btn btn-sm" title={`${attachCommand(s)} — open this background session in a terminal`} onClick={onCopy}>
        <Icon name="copy" size={13} /> Copy attach
      </button>
    );
  }
  const where = view.tmux?.label ? `tmux ${view.tmux.label}` : view.tty;
  return (
    <div className="btn-split">
      <button
        className="btn btn-sm"
        disabled={busy}
        title={`Focus the agent view (${where}${view.cwd ? `, ${tildePath(view.cwd)}` : ""}) — open "${s.name ?? s.job_id}" from there`}
        onClick={onFocus}
      >
        <Icon name="terminal" size={13} /> Agent view
      </button>
      <button className="btn btn-sm" title={`Copy: ${attachCommand(s)}`} aria-label="Copy attach command" onClick={onCopy}>
        <Icon name="copy" size={12} />
      </button>
    </div>
  );
}

export function CacheChip({ cache, now = Date.now() }: { cache: SessionCache; now?: number }) {
  const left = cache.expires_at - now;
  const tokens = formatTokens(cache.tokens);
  const title = `Prompt cache (TTL ${cache.ttl}). Next prompt after expiry re-writes ~${tokens} tokens.`;
  if (left <= 0) {
    return (
      <span className="chip bad" title={title}>
        cold · ↻{tokens}
      </span>
    );
  }
  return (
    <span className={`chip${left < 600_000 ? " warn" : ""}`} title={title}>
      cache {Math.ceil(left / 60_000)}m · {tokens}
    </span>
  );
}

export function costTooltip(c: SessionCost): string {
  const lines = [`main ${formatCost(c.main_usd)} · subagents ${formatCost(c.subagents_usd)} (${c.subagents})`];
  for (const [model, m] of Object.entries(c.by_model)) {
    lines.push(`${shortModel(model)}: ${formatCost(m.usd)} · ${m.msgs} msgs`);
  }
  if (c.unpriced_msgs > 0) lines.push(`${c.unpriced_msgs} msgs of unpriced models not counted`);
  return lines.join("\n");
}

function statusClass(s: AgentSession): string {
  if (!s.live) return "ended";
  if (isWaiting(s)) return "waiting";
  return s.status === "busy" ? "busy" : "idle";
}

function SessionRow({
  session: s,
  showHarness,
  showHost,
  cards,
  onShowCard,
  action,
}: {
  session: AgentSession;
  showHarness: boolean;
  showHost: boolean;
  cards: CardSession[];
  onShowCard: (cardId: string) => void;
  action: React.ReactNode;
}) {
  const status = statusClass(s);
  const [expanded, setExpanded] = useState(false);
  const queryClient = useQueryClient();
  const fork = useSettingsStore((st) => st.sessionSummaryFork);
  const summaries = s.summaries ?? [];
  const cost = summaries.find((x) => x.cost)?.cost; // newest first, and cumulative
  // Summaries are generated from a local transcript: a remote session has none to expand.
  const canExpand = !isRemote(s) && ((s.live && s.harness === "claude") || summaries.length > 0);
  const aiOff = useAiDisabledReason();
  const generate = useMutation({
    mutationFn: () => api.generateLiveSessionSummary(s.session_id, fork),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["claude-sessions"] }),
    onError: (e) => toast.error(`Could not summarize session:\n${String(e)}`),
  });
  return (
    <div className="card sessions-card">
      <div className="sessions-row-head">
        <span className={`sessions-dot sessions-dot-${status}`} title={status} />
        <div className="sessions-main">
          <div className="sessions-title">
            {canExpand ? (
              <button
                className="sessions-name-toggle"
                aria-expanded={expanded}
                title={s.original_name ?? undefined}
                onClick={() => setExpanded((v) => !v)}
              >
                <span className="sessions-name">{s.name ?? s.session_id}</span>
                <span
                  className={`sessions-expand${expanded ? "" : " sessions-expand-closed"}`}
                  aria-label={expanded ? "Hide summary" : "Show summary"}
                  role="img"
                >
                  <Icon name="chev" size={11} />
                </span>
              </button>
            ) : (
              <span className="sessions-name" title={s.original_name ?? undefined}>
                {s.name ?? s.session_id}
              </span>
            )}
            {showHost && (
              <span className="badge badge-host" title={isRemote(s) ? `Host: ${s.host_name}` : "This machine"}>
                {isRemote(s) ? s.host_name : "local"}
              </span>
            )}
            {showHarness && (
              <span className="badge badge-harness" title={`Harness: ${s.harness}`}>
                {s.harness}
              </span>
            )}
            {s.kind === "bg" && (
              <span className="badge badge-pending" title={s.attached ? "Background session viewed via claude attach" : undefined}>
                {s.attached ? "attached" : "background"}
              </span>
            )}
            {isDesktopSession(s) && <span className="badge badge-harness" title="Started by Claude Desktop">desktop</span>}
            {s.focus === "detached" && <span className="badge badge-draft">detached</span>}
            {isWaiting(s) && <span className="badge badge-review">{s.waiting_for ?? "waiting"}</span>}
            {cards.map((c) => (
              <button
                key={c.card_id}
                className="badge badge-pr badge-toggle"
                title="Show on the Board"
                onClick={() => onShowCard(c.card_id)}
              >
                {c.repo.split("/").pop()}#{c.number}
              </button>
            ))}
          </div>
          <div className="sessions-meta">
            <span className="chip" title={s.cwd}>
              <Icon name="folder" size={11} /> {tildePath(s.cwd)}
            </span>
            {s.git_branch && (
              <span className="chip">
                <Icon name="branch" size={11} /> {s.git_branch}
              </span>
            )}
            {s.tmux?.label && (
              <span className="chip" title={`tmux pane ${s.tmux.pane}`}>
                <Icon name="terminal" size={11} /> {s.tmux.label}
              </span>
            )}
            {cost && (
              <span className="chip" title={costTooltip(cost)}>
                {formatCost(cost.total_usd)}
              </span>
            )}
            {s.live && s.cache && <CacheChip cache={s.cache} />}
            <span className="chip">{timeAgo(s.updated_at)}</span>
          </div>
        </div>
        <div className="sessions-actions">{action}</div>
      </div>
      {expanded && (
        <div className="sessions-summaries">
          {summaries.map((sum, i) => (
            <div key={i} className="sessions-summary">
              {sum.generated && sum.date ? (
                <div className="sessions-summary-date">App summary · {timeAgo(sum.date)}</div>
              ) : (
                summaries.length > 1 && sum.date && <div className="sessions-summary-date">{sum.date}</div>
              )}
              <Markdown source={sum.body} />
            </div>
          ))}
          {s.live && (
            <button
              className="btn btn-sm"
              disabled={generate.isPending || aiOff != null}
              title={aiOff ?? "Summarize this session so far; stored separately from the end-of-session summaries"}
              onClick={() => generate.mutate()}
            >
              {generate.isPending ? "Summarizing…" : summaries.length > 0 ? "Regenerate summary" : "Generate summary"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const SESSION_TABS: { key: SessionsTab; label: string }[] = [
  { key: "terminal", label: "Terminal sessions" },
  { key: "routines", label: "Routines" },
  { key: "evaluations", label: "Evaluations" },
  { key: "config", label: "Config" },
];

/** Sessions section: live Claude terminals, routine runs, and routine definitions. */
export function SessionsView() {
  const storedTab = useUIStore((s) => s.sessionsTab);
  const setTab = useUIStore((s) => s.setSessionsTab);
  const evalEnabled = useShadowEvalEnabled();
  const evals = useQuery({ queryKey: ["shadow-evals"], queryFn: () => api.shadowEvalList(200), enabled: evalEnabled });
  const showEvaluations = evalEnabled || storedTab === "evaluations";
  const tab = storedTab === "evaluations" && !showEvaluations ? "terminal" : storedTab;
  const activeEvals = (evals.data ?? []).filter((e) => isActiveEval(e.status));
  const waiting = useWaitingSessions();
  const { unseen } = useUnseenRoutineRuns();
  const activeRuns = [...useActiveRoutineRuns().values()].flat();
  const badges: Partial<Record<SessionsTab, { count: number; tone: "attention" | "error" | "info"; title: string }>> = {
    terminal: {
      count: waiting.length,
      tone: "attention",
      title: `Waiting for input:\n${waiting.map((s) => s.name ?? s.session_id.slice(0, 8)).join("\n")}`,
    },
    // Runs you haven't seen outrank the plain count of runs still going.
    routines:
      unseen.length > 0
        ? {
            count: unseen.length,
            tone: unseen.some((r) => isFailedRun(r.status))
              ? "error"
              : unseen.some((r) => r.status === "needs_attention")
                ? "attention"
                : "info",
            title: `Not seen yet:\n${unseenRunLines(unseen)}`,
          }
        : {
            count: activeRuns.length,
            tone: "info",
            title: `Active:\n${activeRuns.map((r) => `${r.routine_name} · ${r.context_label}`).join("\n")}`,
    },
    evaluations: {
      count: activeEvals.length,
      tone: "info",
      title: `In progress:\n${activeEvals.map((e) => `${e.routine_key} · ${e.context_label}`).join("\n")}`,
    },
  };
  return (
    <div className="cr-main sessions-shell">
      <div className="cr-tabs" role="tablist">
        {SESSION_TABS.filter((t) => t.key !== "evaluations" || showEvaluations).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={t.key === tab}
            className={`cr-tab${t.key === tab ? " active" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {(badges[t.key]?.count ?? 0) > 0 && (
              <span className={`n n-${badges[t.key]!.tone}`} title={badges[t.key]!.title}>
                {badges[t.key]!.count > 99 ? "99+" : badges[t.key]!.count}
              </span>
            )}
          </button>
        ))}
      </div>
      {tab === "terminal" && <TerminalSessions />}
      {tab === "routines" && <RoutinesRunsTab />}
      {tab === "evaluations" && <EvaluationsTab />}
      {tab === "config" && <RoutinesConfigTab />}
    </div>
  );
}
