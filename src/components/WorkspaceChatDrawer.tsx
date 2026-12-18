import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { api } from "../lib/api";
import { useAiDisabledReason, useSettingsStore } from "../lib/settings";
import { confirmDialog } from "../lib/confirm";
import type { WorkspaceChat, WorkspaceChatScope, WorkspaceSnapshot } from "../lib/types";
import {
  diffRefs,
  diffSummary,
  diffTooltip,
  driftMessage,
  isEmptyDiff,
  restoreView,
  sameState,
  useWorkspaceViews,
} from "../lib/workspaceChat";
import { Icon } from "./icons";
import { appendOptimistic, ChatComposer, ChatMessages, useChatProfile } from "./ChatThread";

type Page = "board" | "inbox";

const VISIBLE_TABS = 4;

function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export function WorkspaceChatButton({ page, scope }: { page: Page; scope: WorkspaceChatScope | null }) {
  const open = useWorkspaceViews((s) => s.open[page]);
  const setOpen = useWorkspaceViews((s) => s.setOpen);
  if (!scope) return null;
  return (
    <button
      className={`btn${open ? " active" : ""}`}
      onClick={() => setOpen(page, !open)}
      title={open ? "Hide chat" : "Chat about the items in view"}
      aria-expanded={open}
    >
      <Icon name="bot" size={13} /> Chat
    </button>
  );
}

export function WorkspaceChatDrawer({ page, scope }: { page: Page; scope: WorkspaceChatScope | null }) {
  const open = useWorkspaceViews((s) => s.open[page]);
  const setOpen = useWorkspaceViews((s) => s.setOpen);
  if (!open || !scope) return null;
  return <DrawerBody key={scope} scope={scope} onClose={() => setOpen(page, false)} />;
}

const panelMaxWidth = () => Math.round(window.innerWidth * 0.6);

function useResizablePanelWidth() {
  const width = useSettingsStore((s) => s.workspaceChatWidth);
  const setWidth = useSettingsStore((s) => s.setWorkspaceChatWidth);
  const [live, setLive] = useState<number | null>(null);
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    let next = width;
    const onMove = (ev: MouseEvent) => {
      next = Math.max(280, Math.min(panelMaxWidth(), width - (ev.clientX - startX)));
      setLive(next);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      setWidth(next);
      setLive(null);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  return { width: live ?? width, startResize };
}

function chatLabel(c: WorkspaceChat): string {
  return `${c.title ?? "Naming…"} (${c.item_count})`;
}

function DrawerBody({ scope, onClose }: { scope: WorkspaceChatScope; onClose: () => void }) {
  const queryClient = useQueryClient();
  const chatsKey = ["workspace-chats", scope];
  const chatsQuery = useQuery({ queryKey: chatsKey, queryFn: () => api.workspaceChatList(scope) });
  const current = useWorkspaceViews((s) => s.views[scope]) ?? null;
  const activeStored = useWorkspaceViews((s) => s.activeChat[scope]);
  const setActiveChat = useWorkspaceViews((s) => s.setActiveChat);
  const workdir = useSettingsStore((s) => s.workspaceChatDir);
  const max = useSettingsStore((s) => s.workspaceChatMaxItems);
  const includeDone = useSettingsStore((s) => s.workspaceChatIncludeDone);
  const setIncludeDone = useSettingsStore((s) => s.setWorkspaceChatIncludeDone);
  const aiOff = useAiDisabledReason();
  const [maximized, setMaximized] = useState(false);
  const { width, startResize } = useResizablePanelWidth();

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen("workspace-chat-updated", () =>
      queryClient.invalidateQueries({ queryKey: ["workspace-chats"] }),
    );
    return () => {
      un.then((f) => f());
    };
  }, [queryClient]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const chats = chatsQuery.data ?? [];
  const active = chats.find((c) => c.id === activeStored) ?? chats[chats.length - 1] ?? null;

  const overCap = current != null && current.total > max;
  const createBlocked =
    aiOff ??
    (current == null
      ? "Nothing in view yet"
      : overCap
        ? `Too many items (${current.total} > ${max}): filter more to start a chat`
        : null);

  const create = useMutation({
    mutationFn: (snapshot: WorkspaceSnapshot) => api.workspaceChatCreate(scope, snapshot, workdir),
    onSuccess: (chat) => {
      setActiveChat(scope, chat.id);
      queryClient.invalidateQueries({ queryKey: chatsKey });
    },
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.workspaceChatDelete(id),
    onSuccess: (_, id) => {
      if (activeStored === id) setActiveChat(scope, null);
      queryClient.removeQueries({ queryKey: ["workspace-chat-messages", id] });
      queryClient.invalidateQueries({ queryKey: chatsKey });
    },
  });

  const newChat = () => {
    if (createBlocked || !current || create.isPending) return;
    create.mutate(current);
  };

  const closeChat = async (c: WorkspaceChat) => {
    const ok = await confirmDialog({
      title: `Close "${chatLabel(c)}"?`,
      message: "This deletes the conversation and its history.",
      confirmLabel: "Close chat",
      danger: true,
    });
    if (ok) remove.mutate(c.id);
  };

  const visible = chats.slice(Math.max(0, chats.length - VISIBLE_TABS));
  if (active && !visible.some((c) => c.id === active.id)) visible.splice(0, 1, active);
  const hidden = chats.filter((c) => !visible.some((v) => v.id === c.id));

  return (
    <>
    {!maximized && <div className="resize-handle" onMouseDown={startResize} />}
    <aside
      className={`ws-chat-drawer${maximized ? " ws-chat-drawer--max" : ""}`}
      aria-label="Chat"
      style={{ "--ws-chat-width": `${width}px` } as CSSProperties}
    >
      <div className="chat-header">
        <span className="chat-title">
          <button className="btn btn-sm btn-ghost sidebar-toggle" title="Hide chat (Esc)" onClick={onClose}>
            <Icon name="x" size={12} />
          </button>
          <button
            className="btn btn-sm btn-ghost sidebar-toggle"
            title={maximized ? "Restore panel size" : "Maximize panel"}
            aria-label={maximized ? "Restore panel size" : "Maximize panel"}
            onClick={() => setMaximized(!maximized)}
          >
            <Icon name={maximized ? "collapse" : "expand"} size={12} />
          </button>
          <Icon name="bot" size={13} />
          Chat
        </span>
        {scope === "board" && (
          <label className="ws-chat-include-done" title="Also send the cards of the Done lane to a new chat (selected cards are always sent)">
            <input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} />
            Include Done
          </label>
        )}
        {current && (
          <span className={`ws-chat-count${overCap ? " ws-chat-count--over" : ""}`} title={current.filtersText || "No filters"}>
            {current.total} in view
          </span>
        )}
      </div>

      <div className="ws-chat-tabs" role="tablist">
        {visible.map((c) => (
          <div
            key={c.id}
            role="tab"
            aria-selected={c.id === active?.id}
            className={`ws-chat-tab${c.id === active?.id ? " active" : ""}`}
            title={c.snapshot?.filtersText || "No filters"}
            onClick={() => setActiveChat(scope, c.id)}
          >
            <span className="ws-chat-tab-label">{chatLabel(c)}</span>
            <button
              className="tab-overflow-close"
              title="Close chat"
              onClick={(e) => {
                e.stopPropagation();
                closeChat(c);
              }}
            >
              <Icon name="x" size={10} />
            </button>
          </div>
        ))}
        {hidden.length > 0 && (
          <MoreChats chats={hidden} onPick={(id) => setActiveChat(scope, id)} onClose={closeChat} />
        )}
        <button
          className="tab-overflow-btn ws-chat-new"
          title={createBlocked ?? "New chat on the items in view"}
          disabled={createBlocked != null || create.isPending}
          onClick={newChat}
        >
          <Icon name="plus" size={13} />
        </button>
      </div>

      {overCap && (
        <div className="ws-chat-banner ws-chat-banner--warn">
          Too many items ({current!.total} &gt; {max}): filter more to start a new chat.
        </div>
      )}
      {create.isError && <div className="chat-error ws-chat-inline-error">{String(create.error)}</div>}

      {active ? (
        <ChatTab
          key={active.id}
          chat={active}
          scope={scope}
          current={current}
          overCap={overCap}
          createBlocked={createBlocked}
          onNewChat={newChat}
        />
      ) : (
        <div className="ws-chat-empty">
          <p className="muted">
            Start a chat on the {current?.total ?? 0} item{current?.total === 1 ? "" : "s"} in view. It gets their
            references and fetches what it needs with <code>cr</code> and <code>gh</code>.
          </p>
          <button className="btn btn-primary" disabled={createBlocked != null || create.isPending} title={createBlocked ?? undefined} onClick={newChat}>
            <Icon name="plus" size={13} /> New chat
          </button>
        </div>
      )}
    </aside>
    </>
  );
}

function MoreChats({
  chats,
  onPick,
  onClose,
}: {
  chats: WorkspaceChat[];
  onPick: (id: number) => void;
  onClose: (c: WorkspaceChat) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  return (
    <div className="tab-overflow" ref={ref}>
      <button className="tab-overflow-btn" title={`${chats.length} more chats`} onClick={() => setOpen((o) => !o)}>
        <Icon name="chev" size={14} />
      </button>
      {open && (
        <div className="tab-overflow-menu ws-chat-more-menu">
          {chats.map((c) => (
            <div
              key={c.id}
              className="tab-overflow-row"
              title={c.snapshot?.filtersText || chatLabel(c)}
              onClick={() => {
                onPick(c.id);
                setOpen(false);
              }}
            >
              <span className="tab-overflow-label">{chatLabel(c)}</span>
              <button
                className="tab-overflow-close"
                title="Close chat"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(c);
                }}
              >
                <Icon name="x" size={10} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ChatTab({
  chat,
  scope,
  current,
  overCap,
  createBlocked,
  onNewChat,
}: {
  chat: WorkspaceChat;
  scope: WorkspaceChatScope;
  current: WorkspaceSnapshot | null;
  overCap: boolean;
  createBlocked: string | null;
  onNewChat: () => void;
}) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const workdir = useSettingsStore((s) => s.workspaceChatDir);
  const aiOff = useAiDisabledReason();
  const messagesKey = ["workspace-chat-messages", chat.id];

  const messagesQuery = useQuery({
    queryKey: messagesKey,
    queryFn: () => api.workspaceChatMessages(chat.id),
    refetchOnWindowFocus: false,
  });
  const profile = useChatProfile(
    ["workspace-chat-profile", chat.id],
    () => api.workspaceChatProfileId(chat.id),
    (messagesQuery.data?.length ?? 0) > 0,
  );

  const send = useMutation({
    mutationFn: ({ text, snapshot }: { text: string; snapshot: WorkspaceSnapshot | null }) =>
      api.workspaceChatSend(chat.id, text, profile.picked, workdir, snapshot),
    onSuccess: () => {
      profile.setPicked(null);
      queryClient.invalidateQueries({ queryKey: ["workspace-chat-profile", chat.id] });
      queryClient.invalidateQueries({ queryKey: ["workspace-chats", scope] });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: messagesKey }),
  });

  const submit = (text: string, snapshot: WorkspaceSnapshot | null = null) => {
    if (!text.trim() || send.isPending) return;
    send.mutate({ text, snapshot });
    appendOptimistic(queryClient, messagesKey, text);
  };

  const handleSend = () => {
    const text = input.trim();
    if (!text) return;
    setInput("");
    submit(text);
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const busy = send.isPending;
  const changed = current != null && current.hash !== chat.snapshot_hash;
  const filtersMatch = changed && sameState(current!.state, chat.snapshot.state);
  const drift = filtersMatch ? diffRefs(chat.snapshot.refs ?? [], current!.refs) : null;

  return (
    <>
      {changed && !filtersMatch && (
        <div className="ws-chat-banner">
          <span>The view changed since this chat started.</span>
          <div className="ws-chat-banner-actions">
            <button
              className="btn btn-sm"
              title={`Put this chat's filters back on the page (the chat itself is unchanged): ${chat.snapshot.filtersText || "no filters"}`}
              onClick={() => restoreView(scope, chat.snapshot.state)}
            >
              Restore filters
            </button>
            <button className="btn btn-sm" disabled={createBlocked != null} title={createBlocked ?? "Start another chat on what is in view now"} onClick={onNewChat}>
              New chat from view
            </button>
          </div>
        </div>
      )}
      {drift && !isEmptyDiff(drift) && (
        <div className="ws-chat-banner ws-chat-banner--warn">
          <span title={diffTooltip(drift)}>
            Same filters, but {diffSummary(drift)} since this chat started.
          </span>
          <div className="ws-chat-banner-actions">
            <button
              className="btn btn-sm"
              disabled={busy || overCap || aiOff != null}
              title={
                aiOff ??
                (overCap
                  ? "Too many items in view: filter more first"
                  : `Send the chat the added and removed items, and update its context:\n${diffTooltip(drift)}`)
              }
              onClick={() => submit(driftMessage(drift), current)}
            >
              Tell the chat
            </button>
            <button className="btn btn-sm" disabled={createBlocked != null} title={createBlocked ?? "Start another chat on what is in view now"} onClick={onNewChat}>
              New chat from view
            </button>
          </div>
        </div>
      )}

      <ChatMessages
        messages={messagesQuery.data ?? []}
        busy={busy}
        error={send.isError ? send.error : null}
        empty={`Ask about these ${chat.item_count} item${chat.item_count === 1 ? "" : "s"}, or ask it to act on them.`}
      />

      <ChatComposer
        input={input}
        setInput={setInput}
        textareaRef={textareaRef}
        onSend={handleSend}
        busy={busy}
        disabledReason={aiOff}
        placeholder="Ask about the items… (⌘↵ to send)"
        profile={profile}
      />
    </>
  );
}
