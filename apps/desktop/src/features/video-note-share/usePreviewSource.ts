/**
 * 右栏预览的取源：本地直接播；远程地址先只查缓存（.m3u8 直接流式播），没有缓存时不自动下载，
 * 由用户在画面位置选「下载并播放」或「在线播放」；在线视频交给提供方插件（插件缺失时说明原因）。
 */

import { createElement, useCallback, useState } from "react";
import RemoteVideoLoader from "@/components/RemoteVideoLoader";
import { useVideoNoteSource } from "@/components/VideoNotePanel/useVideoNoteSource";
import { useRemoteVideoStream } from "@/hooks/useRemoteVideoStream";
import { isHlsVideoUrl } from "@/utils/video";
import { isRemoteVideoMeta, type VideoMetaInfo } from "@/types";

export type RemoteChoice = "download" | "stream" | null;

export function usePreviewSource(metaInfo: VideoMetaInfo | null, enabled: boolean) {
  const remoteUrl = metaInfo && isRemoteVideoMeta(metaInfo) ? metaInfo.url : undefined;
  const [selection, setSelection] = useState<{ url?: string; choice: RemoteChoice }>({
    choice: null,
  });
  const choice = selection.url === remoteUrl ? selection.choice : null;
  const stream = enabled && !!remoteUrl && (choice === "stream" || isHlsVideoUrl(remoteUrl));
  const remoteStream = useRemoteVideoStream(stream ? remoteUrl : undefined);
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
      src: remoteStream.streamUrl,
      ready: !remoteStream.loading && !remoteStream.error && !!remoteStream.streamUrl,
      loading: remoteStream.loading,
      error: remoteStream.error,
      loader: createElement(RemoteVideoLoader, {
        coverKey: remoteUrl,
        loading: remoteStream.loading,
        error: remoteStream.error,
        streamProgress: null,
        onRetry: remoteStream.retry,
      }),
      streaming: true,
      useLocalVideo: false,
      cached: false,
      needsDownload: false,
      checking: false,
      retry: remoteStream.retry,
      choose,
    };
  return {
    ...source,
    choose,
  };
}
