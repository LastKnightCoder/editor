import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { platform } from "@/platform";
import { quickTodoShortcutCommands } from "@/commands/contracts/quick-todo-shortcut";
import { visibleShortcutScopes } from "./registry";

const KEY = ["quick-todo-shortcut"] as const;

export function useQuickTodoShortcut() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => quickTodoShortcutCommands.read.call(),
    enabled: platform.kind === "electron",
    staleTime: 30_000,
  });
  const update = useMutation({
    mutationFn: (combo: string) => quickTodoShortcutCommands.update.call(combo),
    onSuccess: value => client.setQueryData(KEY, value),
  });
  return { query, update };
}

export function useShortcutScopes(isEnabled: (key: string) => boolean) {
  const { query } = useQuickTodoShortcut();
  return useMemo(
    () => visibleShortcutScopes(isEnabled, query.data?.combo),
    [isEnabled, query.data?.combo]
  );
}
