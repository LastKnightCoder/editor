/**
 * 视频来源状态：主进程只读本机数据（身份、本地文件是否存在、所在位置），不下载、不联网。
 * 同一来源全局共用一份缓存；视频被改写或删除时按库失效，所有引用一起刷新。
 */

import { useQuery } from "@tanstack/react-query";
import { getVideoSourceStatus, inferVideoSource } from "@/commands/video-source";
import { on } from "@/electron";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import { useVideoProviders } from "@/hooks/useVideoProviders";
import { useAudioProviders } from "@/hooks/useAudioProviders";
import { queryClient } from "@/queryClient";
import useSettingStore from "@/stores/useSettingStore";
import { isOnlineAudioType } from "@/types/online-audio";
import { isOnlineVideoType } from "@/types/online-video";
import { videoSourceKey, type VideoSourceRef, type VideoSourceStatus } from "@/types/video-source";

const databaseId = (database: string) => database.replace(/\.db$/, "");

export const videoSourceKeys = {
  root: (database: string) => ["video-source", databaseId(database)] as const,
  status: (database: string, source: VideoSourceRef) =>
    [...videoSourceKeys.root(database), "status", videoSourceKey(source)] as const,
  infer: (database: string, contentId: number) =>
    [...videoSourceKeys.root(database), "infer", contentId] as const,
};

export function invalidateVideoSources(databaseName?: string) {
  const database = databaseName ?? useSettingStore.getState().setting.database.active;
  void queryClient.invalidateQueries({ queryKey: videoSourceKeys.root(database) });
}

on("video-note:deleted", (_event, payload: { databaseName: string }) =>
  invalidateVideoSources(payload.databaseName)
);
on("audio-note:deleted", (_event, payload: { databaseName: string }) =>
  invalidateVideoSources(payload.databaseName)
);
on("video-source:updated", (_event, payload: { databaseName: string }) =>
  invalidateVideoSources(payload.databaseName)
);
on("audio-source:updated", (_event, payload: { databaseName: string }) =>
  invalidateVideoSources(payload.databaseName)
);
on("entity-context:changed", (_event, payload: { databaseName: string }) => {
  void queryClient.invalidateQueries({
    queryKey: [...videoSourceKeys.root(payload.databaseName), "infer"],
  });
});

/** 本机能判断的不可用原因；网络问题等真正取源时才知道 */
export type VideoSourceProblem = "deleted" | "local-missing" | "plugin-missing" | "unlinked";

export interface ResolvedVideoSource {
  status: VideoSourceStatus | undefined;
  problem: VideoSourceProblem | null;
  loading: boolean;
  error?: string;
}

export function useVideoSourceStatus(source: VideoSourceRef | undefined): ResolvedVideoSource {
  const database = useSettingStore(state => state.setting.database.active);
  const connected = useDatabaseConnected();
  const { ready, providers } = useVideoProviders();
  const audioProviders = useAudioProviders();
  const query = useQuery({
    queryKey: source
      ? videoSourceKeys.status(database, source)
      : [...videoSourceKeys.root(database), "none"],
    queryFn: async () => (await getVideoSourceStatus([source!]))[0],
    enabled: connected && !!source,
    staleTime: 60_000,
  });
  const status = query.data;
  let problem: VideoSourceProblem | null = null;
  if (!source) problem = "unlinked";
  else if (status?.state === "deleted") problem = "deleted";
  else if (status?.state === "available") {
    const type = status.metaInfo.type;
    if (status.localMissing) problem = "local-missing";
    else if (status.media === "audio") {
      if (
        isOnlineAudioType(type) &&
        audioProviders.ready &&
        !audioProviders.providers.some(item => item.id === type)
      )
        problem = "plugin-missing";
    } else if (isOnlineVideoType(type) && ready && !providers.some(item => item.id === type))
      problem = "plugin-missing";
  }
  return {
    status,
    problem,
    loading: !!source && query.isLoading,
    error:
      !status && query.error
        ? query.error instanceof Error
          ? query.error.message
          : String(query.error)
        : undefined,
  };
}

/** 旧节点没有来源：正文恰好只被一个视频持有时按它推断 */
export function useInferredVideoSource(contentId: number | undefined, needed: boolean) {
  const database = useSettingStore(state => state.setting.database.active);
  const connected = useDatabaseConnected();
  return useQuery({
    queryKey: videoSourceKeys.infer(database, contentId ?? 0),
    queryFn: () => inferVideoSource(contentId!),
    enabled: connected && needed && !!contentId,
    staleTime: 60_000,
  }).data;
}
