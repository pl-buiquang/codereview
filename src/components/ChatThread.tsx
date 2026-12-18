import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { ChatMessage } from "../lib/types";
import { profileLabel } from "../lib/aiProfiles";
import { Icon } from "./icons";
import { Markdown } from "./Markdown";

export function appendOptimistic(queryClient: QueryClient, key: QueryKey, text: string) {
  queryClient.setQueryData(key, (old: ChatMessage[] | undefined) => [
    ...(old ?? []),
    {
      id: -Date.now(),
      chat_id: 0,
      role: "user" as const,
      content: text,
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      skills: [],
      created_at: new Date().toISOString(),
    },
  ]);
}

export function useChatProfile(pinnedKey: QueryKey, fetchPinned: () => Promise<number | null>, hasMessages: boolean) {
  const [picked, setPicked] = useState<number | null>(null);
  const profilesQuery = useQuery({ queryKey: ["ai-profiles"], queryFn: api.aiProfileList });
  const pinnedQuery = useQuery({ queryKey: pinnedKey, queryFn: fetchPinned, refetchOnWindowFocus: false });
  const profiles = profilesQuery.data ?? [];
  const runningProfile = pinnedQuery.data ?? profiles.find((p) => p.is_default)?.id ?? null;
  const profileId = picked ?? runningProfile;
  const switching = picked != null && picked !== runningProfile && hasMessages;
  return { profiles, profileId, picked, setPicked, switching };
}

export function SkillChips({ skills }: { skills: string[] }) {
  if (skills.length === 0) return null;
  return (
    <div className="chat-skills" aria-label="Skills used">
      {skills.map((s) => (
        <span key={s} className="chat-skill-chip" title={`The agent used the ${s} skill`}>
          <Icon name="code" size={10} />
          <span className="chat-skill-chip-kind">Skill</span>
          {s}
        </span>
      ))}
    </div>
  );
}

export function ChatMessages({
  messages,
  busy,
  error,
  empty,
}: {
  messages: ChatMessage[];
  busy: boolean;
  error: unknown;
  empty: ReactNode;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);
  return (
    <div className="chat-messages">
      {messages.length === 0 && !busy && <p className="chat-empty muted">{empty}</p>}
      {messages.map((msg) => (
        <div key={msg.id} className={`chat-message chat-message--${msg.role}`}>
          {msg.role === "assistant" ? (
            <>
              <SkillChips skills={msg.skills ?? []} />
              <Markdown source={msg.content} />
            </>
          ) : (
            <p className="chat-message-text">{msg.content}</p>
          )}
          {msg.role === "assistant" && msg.output_tokens != null && (
            <span className="chat-usage">{msg.output_tokens} tok</span>
          )}
        </div>
      ))}
      {busy && (
        <div className="chat-message chat-message--assistant">
          <div className="thinking-indicator">
            <span />
            <span />
            <span />
          </div>
        </div>
      )}
      {error != null && <div className="chat-error">{String(error)}</div>}
      <div ref={endRef} />
    </div>
  );
}

export function ChatComposer({
  input,
  setInput,
  textareaRef,
  onSend,
  busy,
  disabledReason,
  placeholder,
  profile,
}: {
  input: string;
  setInput: (v: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: () => void;
  busy: boolean;
  disabledReason: string | null;
  placeholder: string;
  profile: ReturnType<typeof useChatProfile>;
}) {
  const { profiles, profileId, setPicked, switching } = profile;
  return (
    <div className="chat-input-area">
      <textarea
        ref={textareaRef}
        className="chat-input"
        placeholder={disabledReason ?? placeholder}
        value={input}
        disabled={busy || disabledReason != null}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.altKey)) {
            e.preventDefault();
            onSend();
          }
        }}
        rows={3}
      />
      {switching && (
        <div className="chat-switch-note muted">
          Switching profile starts a new session; the earlier messages are replayed to it once.
        </div>
      )}
      <div className="chat-toolbar">
        <select
          className="chat-model-select"
          value={profileId ?? ""}
          onChange={(e) => setPicked(Number(e.target.value))}
          disabled={busy || disabledReason != null || profiles.length === 0}
          title={disabledReason ?? "Profile (harness and model). Switching starts a new session."}
          aria-label="Profile"
        >
          {profiles
            .filter((p) => p.host_id == null || p.id === profileId)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {profileLabel(p)}
              </option>
            ))}
        </select>
        <button
          className="btn btn-primary btn-sm"
          disabled={!input.trim() || busy || disabledReason != null}
          title={disabledReason ?? undefined}
          onClick={onSend}
        >
          Send
        </button>
      </div>
    </div>
  );
}
