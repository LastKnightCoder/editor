/** 全局 QueryClient 单例：main.tsx 的 Provider 与模块级订阅失效（如 flashcards:changed）共用 */

import { QueryClient } from "@tanstack/react-query";
import { on } from "@/electron";
import { refreshDatabaseQueries } from "@/services/database-query";
import type { DatabaseReplicaNotice } from "../shared/database-reads";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      gcTime: 30 * 60 * 1000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

on("database:replica-committed", (_event, notice: DatabaseReplicaNotice) => {
  void refreshDatabaseQueries(queryClient, notice);
});
