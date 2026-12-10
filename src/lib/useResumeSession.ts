import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useSettingsStore } from "./settings";
import { toast } from "./toast";

/** Resume an agent session in a new terminal, the way the user's settings open one. */
export function useResumeSession() {
  const queryClient = useQueryClient();
  const defaultTerminal = useSettingsStore((s) => s.defaultTerminal);
  const tmuxTarget = useSettingsStore((s) => s.tmuxTarget);
  const tmuxSessionName = useSettingsStore((s) => s.tmuxSessionName);
  return useMutation({
    mutationFn: (r: { session_id: string; cwd: string; harness: string }) =>
      api.resumeClaudeSession(r.session_id, r.cwd, null, defaultTerminal, tmuxTarget, tmuxSessionName, r.harness),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["claude-sessions"] }),
    onError: (e) => toast.error(`Could not resume session:\n${String(e)}`),
  });
}
