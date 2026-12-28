import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { invalidateMirrorQueries } from "./sync";
import { toast } from "./toast";

/** Turn "Watch open PRs" on or off for repos; turning it on runs an inbox sync so their PRs show up. */
export function useSetRepoWatch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, on }: { ids: number[]; on: boolean }) => api.setRepositoriesWatch(ids, on),
    onSuccess: (_data, { on }) => {
      queryClient.invalidateQueries({ queryKey: ["repositories"] });
      queryClient.invalidateQueries({ queryKey: ["inbox"] });
      if (on) {
        api
          .syncNow("inbox", "forced", [])
          .then(invalidateMirrorQueries)
          .catch((e) => toast.error(`Sync failed:\n${String(e)}`));
      }
    },
    onError: (e) => toast.error(`Could not change watched repos:\n${String(e)}`),
  });
}
