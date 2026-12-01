/**
 * 视频笔记转录：通用转录流程（useMediaNoteTranscription）接上视频的取本地文件
 * （本地 / 远程缓存 / 在线视频下载）、平台字幕与写库命令。
 * 项目条目视频页与白板视频抽屉共用。
 */

import { useCallback } from "react";
import { updateVideoNoteTranscript } from "@/commands";
import { ensureOnlineVideo } from "@/commands/online-video-cache";
import {
  downloadRemoteVideoWithProgress,
  getRemoteVideoCacheStatus,
} from "@/commands/remote-video-cache";
import { isLocalVideoMeta, isRemoteVideoMeta, type VideoNote } from "@/types";
import { onlineVideoRef } from "@/types/online-video";
import {
  useMediaNoteTranscription,
  type TranscriptPatch,
} from "@/components/MediaNote/useMediaNoteTranscription";
import type { VideoTranscriptionProgress } from "./video-transcription.binding";
import { useVideoNoteCaptions } from "./useVideoNoteCaptions";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";

export type {
  LLMConfirmRequest,
  PendingSubtitleImport,
  TranscriptPatch,
} from "@/components/MediaNote/useMediaNoteTranscription";

const isRemoteHttpUrl = (value: string) =>
  /^https?:\/\//i.test(value) && !/^https?:\/\/localhost/i.test(value);

const getVideoLocalPath = async (
  videoNote: VideoNote | null,
  signal: AbortSignal,
  setProgress: (progress: VideoTranscriptionProgress) => void
): Promise<string | null> => {
  if (!videoNote) return null;
  const commands = bindDatabaseCommands(
    { getRemoteVideoCacheStatus, downloadRemoteVideoWithProgress, ensureOnlineVideo },
    currentCommandScope()
  );
  const { metaInfo } = videoNote;

  const getRemoteVideoLocalPath = async (remoteUrl: string) => {
    const status = await commands.getRemoteVideoCacheStatus(remoteUrl);
    signal.throwIfAborted();
    if (status?.localPath) return status.localPath;

    setProgress({ kind: "downloading" });
    const result = await commands.downloadRemoteVideoWithProgress({ url: remoteUrl }, p => {
      if (signal.aborted) return;
      setProgress({
        kind: "service",
        progress: p,
        download: true,
        downloadPercent: typeof p.progress === "number" ? p.progress : undefined,
      });
    });
    return result.localPath || null;
  };

  if (isLocalVideoMeta(metaInfo))
    return isRemoteHttpUrl(metaInfo.filePath)
      ? getRemoteVideoLocalPath(metaInfo.filePath)
      : metaInfo.filePath;
  if (isRemoteVideoMeta(metaInfo)) return getRemoteVideoLocalPath(metaInfo.url);
  const result = await commands.ensureOnlineVideo(
    { providerId: metaInfo.type, ref: onlineVideoRef(metaInfo), title: metaInfo.title },
    {
      onProgress: p => {
        if (signal.aborted) return;
        setProgress({
          kind: "service",
          progress: p,
          download: true,
          downloadPercent: typeof p.percent === "number" ? p.percent : undefined,
        });
      },
    }
  );
  return result.localPath;
};

interface UseVideoNoteTranscriptionOptions {
  videoNote: VideoNote | null;
  onTranscriptSaved: (patch: TranscriptPatch) => void;
  onSubtitleImported?: () => void;
}

export function useVideoNoteTranscription({
  videoNote,
  onTranscriptSaved,
  onSubtitleImported,
}: UseVideoNoteTranscriptionOptions) {
  const getLocalPath = useCallback(
    (signal: AbortSignal, report: (progress: VideoTranscriptionProgress) => void) =>
      getVideoLocalPath(videoNote, signal, report),
    [videoNote]
  );
  const useCaptions = (manualTranscription: boolean) =>
    useVideoNoteCaptions(videoNote, manualTranscription, onTranscriptSaved);
  return useMediaNoteTranscription({
    media: "video",
    record: videoNote,
    getLocalPath,
    saveTranscript: updateVideoNoteTranscript,
    onTranscriptSaved,
    onSubtitleImported,
    useCaptions,
  });
}
