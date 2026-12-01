import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as publicShareCommands from "@/commands/public-share";
import { on } from "@/electron";
import { queryClient } from "@/queryClient";
import { databaseQueryKey } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import type { PublicShareTarget } from "@/types/public-share";

const databaseId = (database: string) => database.replace(/\.db$/, "");

export const publicShareKeys = {
  all: ["public-share"] as const,
  root: (database: string) => ["public-share", databaseId(database)] as const,
  overview: (database: string, viewSourceId: string | undefined, connectionId?: string) =>
    databaseQueryKey(
      [...publicShareKeys.root(database), "overview", viewSourceId ?? "current"] as const,
      connectionId
    ),
  status: (database: string, target: PublicShareTarget | null, connectionId?: string) =>
    databaseQueryKey(
      [...publicShareKeys.root(database), "status", target?.kind, target?.id] as const,
      connectionId
    ),
  devices: (database: string, spaceId: string | null, connectionId?: string) =>
    databaseQueryKey(
      [...publicShareKeys.root(database), "devices", spaceId] as const,
      connectionId
    ),
  pairings: (database: string, spaceId: string | null, connectionId?: string) =>
    databaseQueryKey(
      [...publicShareKeys.root(database), "pairings", spaceId] as const,
      connectionId
    ),
};

// 发布、取消、关联与后台刷新完成后主进程广播；列表与标题标记一起重读。
on("public-share:changed", () => {
  void queryClient.invalidateQueries({ queryKey: publicShareKeys.all });
});

export function usePublicShareCommands() {
  const database = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(publicShareCommands, database);
  return { database, commands, connectionId };
}

export function usePublicShareOverview(viewSourceId?: string, enabled = true) {
  const { database, commands, connectionId } = usePublicShareCommands();
  return useQuery({
    queryKey: publicShareKeys.overview(database, viewSourceId, connectionId),
    queryFn: () => commands.getPublicShareOverview(viewSourceId),
    enabled: enabled && Boolean(database),
    refetchOnWindowFocus: true,
  });
}

/** 标题旁的标记只读本机缓存，不发网络请求。 */
export function usePublicShareStatus(target: PublicShareTarget | null) {
  const { database, commands, connectionId } = usePublicShareCommands();
  return useQuery({
    queryKey: publicShareKeys.status(database, target, connectionId),
    queryFn: () => commands.getPublicShareContentStatus(target!),
    enabled: Boolean(database && target && target.id > 0),
    staleTime: 30_000,
  });
}

export function usePublicShareDevices(spaceId: string | null, enabled: boolean) {
  const { database, commands, connectionId } = usePublicShareCommands();
  return useQuery({
    queryKey: publicShareKeys.devices(database, spaceId, connectionId),
    queryFn: () => commands.getPublicShareDevices(spaceId!),
    enabled: enabled && Boolean(spaceId),
  });
}

/** 已授权设备上待确认的关联请求；设置页打开期间定时检查。 */
export function usePublicSharePendingPairings(spaceId: string | null, enabled: boolean) {
  const { database, commands, connectionId } = usePublicShareCommands();
  return useQuery({
    queryKey: publicShareKeys.pairings(database, spaceId, connectionId),
    queryFn: () => commands.getPublicSharePendingPairings(spaceId!),
    enabled: enabled && Boolean(spaceId),
    refetchInterval: 15_000,
    retry: false,
  });
}

export function useInvalidatePublicShare() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: publicShareKeys.all });
}

export function useCancelPublicShare() {
  const { commands } = usePublicShareCommands();
  const invalidate = useInvalidatePublicShare();
  return useMutation({
    mutationFn: (input: { viewSourceId: string; shareId: string; revision: number }) =>
      commands.cancelPublicShare(input.viewSourceId, input.shareId, input.revision),
    onSettled: () => invalidate(),
  });
}
