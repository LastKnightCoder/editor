import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import { resolveLocalMediaPath, toLocalMediaPreviewUrl } from "@/utils/localMediaPath";
import { readBinaryFile, getFileBaseName } from "@/commands/file";
import { createElement, type ComponentProps } from "react";
import { useBoard } from "@tau/whiteboard";
import { IResourceService } from "@tau/shared/host-services";
import type { Board, WhiteboardAPI } from "@tau/whiteboard";
import type { MediaCapabilities, VideoSourceEntry } from "@tau/whiteboard/extensions";
import { getVideoProviders } from "@/commands/plugin-video";
import { getAudioProviders } from "@/commands/plugin-audio";
import {
  closeOnlineAudioStream,
  getOnlineAudioCacheStatus,
  openOnlineAudioStream,
} from "@/commands/online-audio-cache";
import { onlineAudioRef } from "@/types/online-audio";
import type { OnlineAudioMeta } from "@tau/whiteboard";
import { uploadResource } from "@/hooks/useUploadResource";
import { downloadFile } from "@/utils/download";
import { getImageInfo, getVideoInfo } from "@/utils";
import LocalImage from "@/components/LocalImage";

/** 桌面媒体宿主能力：选择器模态直接调用，服务注册表（IResourceService 等）亦从此取 */
export const desktopMedia: MediaCapabilities = {
  upload: uploadResource,
  download: downloadFile,
  imageInfo: getImageInfo,
  videoInfo: getVideoInfo,
};

/** 内置媒体扩展的菜单动作白名单（mediaMenu 的受限项） */
export const desktopMediaActions = [
  "image-url",
  "image-local",
  "image-ai",
  "video-local",
  "video-url",
  "open-video-note",
  "audio-local",
  "audio-url",
  "audio-tts",
] as const;

/** 每个启用的视频插件一个添加入口 */
export const desktopVideoSources = (): VideoSourceEntry[] =>
  getVideoProviders().providers.map(definition => ({
    id: definition.id,
    label: definition.name,
  }));

/** 每个启用的音频插件一个添加入口 */
export const desktopAudioSources = (): VideoSourceEntry[] =>
  getAudioProviders().providers.map(definition => ({
    id: definition.id,
    label: definition.name,
  }));

/** 插件音频的播放地址每次经提供方获取（已缓存或 extract 源播本地文件，带请求头时经本机代理） */
export async function resolveDesktopOnlineAudio(meta: OnlineAudioMeta, signal: AbortSignal) {
  const target = { providerId: meta.type, ref: onlineAudioRef(meta) };
  const previewLocal = async (localPath: string) => {
    const preview = await toLocalMediaPreviewUrl(localPath);
    if (signal.aborted) {
      if (preview.method === "blob") URL.revokeObjectURL(preview.url);
      signal.throwIfAborted();
    }
    return {
      url: preview.url,
      release: () => {
        if (preview.method === "blob") URL.revokeObjectURL(preview.url);
      },
    };
  };
  const cached = await getOnlineAudioCacheStatus(target).catch(() => null);
  signal.throwIfAborted();
  if (cached) return previewLocal(cached.localPath);
  const opened = await openOnlineAudioStream(target, signal);
  if (opened.localPath) return previewLocal(opened.localPath);
  return {
    url: opened.url,
    release: () => {
      if (opened.sessionId)
        void closeOnlineAudioStream(opened.sessionId).catch(error =>
          console.warn("释放白板音频播放流失败", error)
        );
    },
  };
}

/** 图片渲染组件（本地资源解析等桌面能力） */
function DesktopMediaImage(props: ComponentProps<typeof LocalImage>) {
  const api = useBoard();
  return createElement(LocalImage, {
    ...props,
    resolveResource: api.tryGetService(IResourceService)?.remoteResourceToLocal,
  });
}
export const desktopMediaImage = DesktopMediaImage;

export const whiteboardMedia = (board: Board): MediaCapabilities => ({
  ...desktopMedia,
  upload: file => board.getService(IResourceService).upload(file),
});

export async function prepareWhiteboardImage(
  board: Board | WhiteboardAPI,
  url: string,
  available: () => boolean = () => true
): Promise<string> {
  if (!getWhiteboardDocument(board) || /^https?:/.test(url)) return url;
  const canSubmit = board.captureSubmission();
  const valid = () => canSubmit() && available();
  let file: File;
  if (/^(blob:|data:)/.test(url)) {
    const blob = await (await fetch(url)).blob();
    file = new File([blob], "generated.png", { type: blob.type });
  } else {
    const path = await resolveLocalMediaPath(url),
      bytes = await readBinaryFile(path);
    file = new File([Uint8Array.from(bytes)], await getFileBaseName(path), { type: "image/png" });
  }
  if (!valid())
    throw Object.assign(new Error("图片目标已变化"), { code: "WHITEBOARD_IMAGE_TARGET_CHANGED" });
  return board.getService(IResourceService).upload(file);
}
