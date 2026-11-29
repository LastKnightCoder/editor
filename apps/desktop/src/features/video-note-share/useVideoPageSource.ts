/**
 * 视频页的来源接线：取视频的稳定身份写进新插入的时间戳与截图，
 * 并把本页播放器登记给定位服务（同源引用就地跳转，保持播放 / 暂停）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getVideoSourceReference } from "@/commands/video-source";
import { registerVideoPlayer } from "@/editor-extensions/video-ref/locator";
import type { VideoRefStamp } from "@/editor-extensions/video-ref/types";
import { isRemoteVideoMeta, type VideoMetaInfo } from "@/types";
import type { VideoSourceRef } from "@/types/video-source";
import type { VideoController } from "@/components/VideoNotePanel/VideoController";
import { on, off } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";

const originUrl = (meta: VideoMetaInfo | undefined) => {
  if (!meta) return undefined;
  if (isRemoteVideoMeta(meta)) return meta.url;
  const url = (meta as { url?: unknown }).url;
  return typeof url === "string" && /^https?:\/\//.test(url) ? url : undefined;
};

/** 元素在当前可见的视图里（Activity 隐藏、被盖住的页面没有布局盒） */
export const isElementVisible = (element: Element | null | undefined) =>
  !!element &&
  element.isConnected &&
  !element.closest("[inert]") &&
  element.getClientRects().length > 0 &&
  getComputedStyle(element).visibility !== "hidden";

export function useVideoPageSource(options: {
  videoNoteId: number;
  videoTitle: string;
  metaInfo: VideoMetaInfo | undefined;
  controller: VideoController;
  getVideoElement(): HTMLVideoElement | null;
  selectNote?(noteId: number): void;
  onMetaInfoChange?(metaInfo: VideoMetaInfo): void;
}) {
  const { videoNoteId, videoTitle, metaInfo, controller, getVideoElement } = options;
  const [source, setSource] = useState<VideoSourceRef | undefined>();
  const callbacks = useRef(options);
  callbacks.current = options;
  const database = useSettingStore(state => state.setting.database.active);
  useEffect(() => {
    const changed = (
      _event: unknown,
      payload: { databaseName: string; videoNoteId: number; metaInfo: VideoMetaInfo }
    ) => {
      if (
        payload.databaseName.replace(/\.db$/, "") === database.replace(/\.db$/, "") &&
        payload.videoNoteId === videoNoteId
      )
        callbacks.current.onMetaInfoChange?.(payload.metaInfo);
    };
    on("video-source:updated", changed);
    return () => off("video-source:updated", changed);
  }, [database, videoNoteId]);

  useEffect(() => {
    let cancelled = false;
    setSource(undefined);
    getVideoSourceReference(videoNoteId)
      .then(reference => !cancelled && setSource(reference))
      .catch(error => {
        if (!cancelled) console.error("Failed to resolve video source:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [videoNoteId]);

  const latest = useRef({ videoTitle, metaInfo, source });
  latest.current = { videoTitle, metaInfo, source };
  const stamp = useCallback((): VideoRefStamp => {
    const { source, videoTitle, metaInfo } = latest.current;
    if (!source) return {};
    const url = originUrl(metaInfo);
    return { source, origin: { title: videoTitle, ...(url ? { url } : {}) } };
  }, []);

  const getElement = useRef(getVideoElement);
  getElement.current = getVideoElement;
  useEffect(() => {
    if (!source) return;
    let waiting: number | undefined;
    let removeMetadata: (() => void) | undefined;
    const seekWhenReady = (time: number, tries = 0) => {
      const video = getElement.current();
      if (video && video.readyState >= 1) return controller.seekTo(time);
      if (video) {
        const seek = () => controller.seekTo(time);
        video.addEventListener("loadedmetadata", seek, { once: true });
        removeMetadata = () => video.removeEventListener("loadedmetadata", seek);
        return;
      }
      // 视频还在取源（在线视频下载、远程缓存），元素出现后再定位
      if (tries < 600) waiting = window.setTimeout(() => seekWhenReady(time, tries + 1), 500);
    };
    const unregister = registerVideoPlayer(source, {
      kind: "page",
      selectNote: noteId => callbacks.current.selectNote?.(noteId),
      seekTo: time => {
        window.clearTimeout(waiting);
        removeMetadata?.();
        seekWhenReady(time);
      },
      isVisible: () => isElementVisible(getElement.current()),
    });
    return () => {
      window.clearTimeout(waiting);
      removeMetadata?.();
      unregister();
    };
  }, [source, controller]);

  return { source, stamp };
}
