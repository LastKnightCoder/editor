/**
 * 右栏预览的取源：本地直接播；远程地址先只查缓存，没有缓存时不自动下载，
 * 由用户在画面位置选「下载并播放」或「在线播放」；在线视频交给提供方插件（插件缺失时说明原因）。
 */

import { useCallback, useState } from "react";
import { useVideoNoteSource } from "@/components/VideoNotePanel/useVideoNoteSource";
import { isRemoteVideoMeta, type VideoMetaInfo } from "@/types";

export type RemoteChoice = "download" | "stream" | null;

export function usePreviewSource(metaInfo: VideoMetaInfo | null, enabled: boolean) {
  const remoteUrl = metaInfo && isRemoteVideoMeta(metaInfo) ? metaInfo.url : undefined;
  const [selection, setSelection] = useState<{ url?: string; choice: RemoteChoice }>({
    choice: null,
  });
  const choice = selection.url === remoteUrl ? selection.choice : null;
  const stream = enabled && !!remoteUrl && choice === "stream";
  const source = useVideoNoteSource(enabled && !stream ? metaInfo : null, {
    autoDownload: choice === "download",
  });
  const choose = useCallback(
    (choice: RemoteChoice) => setSelection({ url: remoteUrl, choice }),
    [remoteUrl]
  );

  if (stream)
    return {
      ...source,
      src: remoteUrl,
      ready: true,
      loading: false,
      error: null,
      useLocalVideo: false,
      cached: false,
      needsDownload: false,
      checking: false,
      choose,
    };
  return {
    ...source,
    choose,
  };
}
