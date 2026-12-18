import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useAiDisabledReason } from "../lib/settings";
import { confirmDialog } from "../lib/confirm";
import { Icon } from "./icons";
import { appendOptimistic, ChatComposer, ChatMessages, useChatProfile } from "./ChatThread";

export const MODEL_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Default" },
  { value: "sonnet", label: "Sonnet" },
  { value: "opus", label: "Opus" },
  { value: "fable", label: "Fable" },
];

interface ChatPanelProps {
  reviewId: number;
  paneCollapsed: boolean;
  onToggle: () => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  /** Message pre-filled from "Send to Chat" in the diff composer. */
  pendingMessage: string | null;
  onPendingConsumed: () => void;
  /** Text to put in the input (not sent), e.g. a GitHub thread reference. */
  draftMessage?: string | null;
  onDraftConsumed?: () => void;
}

export function ChatPanel({
  reviewId,
  paneCollapsed,
  onToggle,
  maximized = false,
  onToggleMaximize,
  pendingMessage,
  onPendingConsumed,
  draftMessage = null,
  onDraftConsumed,
}: ChatPanelProps) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesKey = ["chat-messages", reviewId];

  const aiOff = useAiDisabledReason();

  const messagesQuery = useQuery({
    queryKey: messagesKey,
    queryFn: () => api.chatMessages(reviewId),
    refetchOnWindowFocus: false,
  });

  const worktreeQuery = useQuery({
    queryKey: ["chat-branch", reviewId],
    queryFn: () => api.chatWorktree(reviewId),
    refetchOnWindowFocus: false,
  });

  const profile = useChatProfile(
    ["chat-profile", reviewId],
    () => api.chatProfileId(reviewId),
    (messagesQuery.data?.length ?? 0) > 0,
  );

  const sendMutation = useMutation({
    mutationFn: (text: string) => api.chatSend(reviewId, text, profile.picked),
    onSuccess: () => {
      profile.setPicked(null);
      queryClient.invalidateQueries({ queryKey: ["chat-profile", reviewId] });
      queryClient.invalidateQueries({ queryKey: messagesKey });
      queryClient.invalidateQueries({ queryKey: ["chat-branch", reviewId] });
      queryClient.invalidateQueries({ queryKey: ["review", reviewId] });
    },
  });

  const clearMutation = useMutation({
    mutationFn: () => api.chatClear(reviewId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: messagesKey });
      queryClient.invalidateQueries({ queryKey: ["chat-branch", reviewId] });
      queryClient.invalidateQueries({ queryKey: ["chat-profile", reviewId] });
      sendMutation.reset();
    },
  });

  useEffect(() => {
    if (pendingMessage === null) return;
    onPendingConsumed();
    if (sendMutation.isPending) return;
    sendMutation.mutate(pendingMessage);
    appendOptimistic(queryClient, messagesKey, pendingMessage);
  }, [pendingMessage]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (draftMessage === null) return;
    onDraftConsumed?.();
    setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${draftMessage}` : draftMessage));
    setTimeout(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.scrollTop = ta.scrollHeight;
    }, 0);
  }, [draftMessage]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSend = () => {
    const text = input.trim();
    if (!text || sendMutation.isPending) return;
    setInput("");
    sendMutation.mutate(text);
    appendOptimistic(queryClient, messagesKey, text);
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  if (paneCollapsed) {
    return (
      <div className="chat-panel chat-panel--collapsed">
        <button
          className="btn btn-sm btn-ghost sidebar-toggle sidebar-expand-btn"
          title="Show chat (')"
          onClick={onToggle}
        >
          <Icon name="bot" size={14} />
        </button>
      </div>
    );
  }

  const messages = messagesQuery.data ?? [];
  const busy = sendMutation.isPending;

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <span className="chat-title">
          <button
            className="btn btn-sm btn-ghost sidebar-toggle"
            title="Hide chat (')"
            onClick={onToggle}
          >
            <Icon name="x" size={12} />
          </button>
          {onToggleMaximize && (
            <button
              className="btn btn-sm btn-ghost sidebar-toggle"
              title={maximized ? "Restore panel size" : "Maximize panel"}
              aria-label={maximized ? "Restore panel size" : "Maximize panel"}
              onClick={onToggleMaximize}
            >
              <Icon name={maximized ? "collapse" : "expand"} size={12} />
            </button>
          )}
          <Icon name="bot" size={13} />
          Chat
          {worktreeQuery.data?.branch && (
            <span className="chat-branch">{worktreeQuery.data.branch}</span>
          )}
        </span>
        <div className="chat-header-actions">
          {messages.length > 0 && (
            <button
              className="btn btn-sm btn-ghost"
              title="Clear conversation"
              disabled={busy || clearMutation.isPending}
              onClick={async () => {
                const ok = await confirmDialog({
                  title: "Clear chat?",
                  message: "This will delete the conversation history and start a fresh session.",
                  confirmLabel: "Clear",
                  danger: true,
                });
                if (ok) clearMutation.mutate();
              }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {worktreeQuery.data?.is_main && (
        <div className="chat-main-checkout" title={worktreeQuery.data.path}>
          Editing the main checkout ({worktreeQuery.data.path}), not a separate worktree
        </div>
      )}

      <ChatMessages
        messages={messages}
        busy={busy}
        error={sendMutation.isError ? sendMutation.error : null}
        empty="Ask anything about this review — the assistant can read, edit, and commit code on the review's branch."
      />

      <ChatComposer
        input={input}
        setInput={setInput}
        textareaRef={textareaRef}
        onSend={handleSend}
        busy={busy}
        disabledReason={aiOff}
        placeholder="Ask about the changes… (⌘↵ to send)"
        profile={profile}
      />
    </div>
  );
}
