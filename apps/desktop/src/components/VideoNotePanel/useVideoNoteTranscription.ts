/**
 * 视频笔记转录：通用转录流程（useMediaNoteTranscription）接上视频的取本地文件
 * （本地 / 远程缓存 / 在线视频下载）、平台字幕与写库命令。
 * 项目条目视频页与白板视频抽屉共用。
 */

import { useCallback } from "react";
import {
  editVideoNoteTranscriptSegment,
  updateVideoNoteTranscript,
  getVideoNoteById,
} from "@/commands";
import {
  ensureOnlineVideoMedia,
  extractRemoteVideoAudio,
  releaseOnlineVideoMedia,
} from "@/commands/online-video-cache";
import {
  downloadRemoteVideoWithProgress,
  getRemoteVideoCacheStatus,
} from "@/commands/remote-video-cache";
import useSettingStore from "@/stores/useSettingStore";
import { isLocalVideoMeta, isRemoteVideoMeta, type VideoNote } from "@/types";
import { onlineVideoRef } from "@/types/online-video";
import type { OnlineVideoMediaResult } from "../../../shared/video-renderer";
import type { LocalMediaSource } from "@/components/MediaNote/localMedia";
import { isHlsVideoUrl } from "@/utils/video";
import {
  useMediaNoteTranscription,
  type TranscriptPatch,
  type UseMediaNoteTranscriptionOptions,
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
  /^https?:\/\//i.test(value) && !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(value);

/** 视频的本机媒体：本地直接用；远程 / 在线视频按来源缓存或按需仅抽音频（转录与说话人区分共用） */
export const getVideoLocalPath = async (
  videoNote: VideoNote | null,
  signal: AbortSignal,
  setProgress: (progress: VideoTranscriptionProgress) => void
): Promise<LocalMediaSource | null> => {
  if (!videoNote) return null;
  const commands = bindDatabaseCommands(
    {
      getRemoteVideoCacheStatus,
      downloadRemoteVideoWithProgress,
      ensureOnlineVideoMedia,
      extractRemoteVideoAudio,
    },
    currentCommandScope()
  );
  const { metaInfo } = videoNote;
  const autoCacheRemoteVideo = useSettingStore.getState().setting.misc.video.autoCacheRemote;

  const retainMedia = async (media: OnlineVideoMediaResult): Promise<LocalMediaSource> => {
    if (signal.aborted) {
      await releaseOnlineVideoMedia(media);
      signal.throwIfAborted();
    }
    return media.temporary
      ? {
          localPath: media.localPath,
          mediaKind: media.mediaKind,
          release: () => releaseOnlineVideoMedia(media),
        }
      : media.localPath;
  };

  const getRemoteVideoLocalPath = async (remoteUrl: string) => {
    const status = await commands.getRemoteVideoCacheStatus(remoteUrl);
    signal.throwIfAborted();
    if (status?.localPath) return status.localPath;

    if (isHlsVideoUrl(remoteUrl) || !autoCacheRemoteVideo) {
      setProgress({ kind: "extracting" });
      const extracted = await commands.extractRemoteVideoAudio(remoteUrl, {
        signal,
        onProgress: p => {
          if (signal.aborted) return;
          setProgress({
            kind: "service",
            progress: p,
            download: true,
            downloadPercent: typeof p.percent === "number" ? p.percent : undefined,
          });
        },
      });
      return retainMedia(extracted);
    }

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
    signal.throwIfAborted();
    return result.localPath || null;
  };

  if (isLocalVideoMeta(metaInfo))
    return isRemoteHttpUrl(metaInfo.filePath)
      ? getRemoteVideoLocalPath(metaInfo.filePath)
      : metaInfo.filePath;
  if (isRemoteVideoMeta(metaInfo)) return getRemoteVideoLocalPath(metaInfo.url);
  const result = await commands.ensureOnlineVideoMedia(
    { providerId: metaInfo.type, ref: onlineVideoRef(metaInfo), title: metaInfo.title },
    {
      signal,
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
  return retainMedia(result);
};

interface UseVideoNoteTranscriptionOptions {
  videoNote: VideoNote | null;
  onTranscriptSaved: (patch: TranscriptPatch) => void;
  onSubtitleImported?: () => void;
  /** 保存前再加工转录段（项目视频页的说话人区分） */
  refineSegments?: UseMediaNoteTranscriptionOptions["refineSegments"];
}

export function useVideoNoteTranscription({
  videoNote,
  onTranscriptSaved,
  onSubtitleImported,
  refineSegments,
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
    getRecord: getVideoNoteById,
    getLocalPath,
    saveTranscript: updateVideoNoteTranscript,
    saveSegment: editVideoNoteTranscriptSegment,
    onTranscriptSaved,
    onSubtitleImported,
    useCaptions,
    refineSegments,
  });
}
