/**
 * 辅助窗口 → 主窗口：请求打开页面 / 内容（BroadcastChannel，同源窗口共享）。
 * 调用方先经 platform.window.showAndFocus 把主窗口带到前台。
 */

import { openContent } from "./open-content";
import { openPage } from "./page-navigation";
import { showAndFocusWindow } from "@/commands/window";
import { isVideoSourceRef, type VideoSourceRef } from "@/types/video-source";
import useSettingStore from "@/stores/useSettingStore";

const CHANNEL = "tau-open-page";

type OpenRequest =
  | { key: string }
  | { content: { type: string; id: number } }
  | {
      video: { source: VideoSourceRef; time?: number; contentId?: number; noteId?: number };
      databaseName: string;
    };

function post(request: OpenRequest) {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(request);
  channel.close();
}

/** 打开页面（如番茄小窗回到专注页） */
export function requestOpenPageInMainWindow(key: string) {
  post({ key });
}

/** 打开内容详情（卡片 / 文章 / 项目文档，口径同 openContent） */
export function requestOpenContentInMainWindow(type: string, id: number) {
  post({ content: { type, id } });
}

export async function requestOpenVideoInMainWindow(
  source: VideoSourceRef,
  time?: number,
  contentId?: number,
  noteId?: number
) {
  const databaseName = useSettingStore.getState().setting.database.active;
  await showAndFocusWindow();
  post({
    video: {
      source,
      ...(time !== undefined ? { time } : {}),
      ...(contentId !== undefined ? { contentId } : {}),
      ...(noteId !== undefined ? { noteId } : {}),
    },
    databaseName,
  });
}

async function handle(request: OpenRequest) {
  try {
    if ("video" in request) {
      if (
        request.databaseName.replace(/\.db$/, "") !==
        useSettingStore.getState().setting.database.active.replace(/\.db$/, "")
      )
        throw new Error("资料库已切换，请在原资料库打开视频");
      const { openVideoPage } = await import("@/editor-extensions/video-ref/openVideoPage");
      await openVideoPage(
        request.video.source,
        request.video.time,
        request.video.contentId,
        request.video.noteId
      );
    } else if ("key" in request) openPage(request.key);
    else await openContent(request.content.type, request.content.id);
  } catch (error) {
    console.warn("辅助窗口请求打开失败:", error);
  }
}

function isOpenRequest(data: unknown): data is OpenRequest {
  if (!data || typeof data !== "object") return false;
  const value = data as Record<string, unknown>;
  if (typeof value.key === "string") return true;
  if (value.video && typeof value.video === "object") {
    const video = value.video as Record<string, unknown>;
    return (
      typeof value.databaseName === "string" &&
      isVideoSourceRef(video.source) &&
      (video.time === undefined ||
        (typeof video.time === "number" && Number.isFinite(video.time) && video.time >= 0)) &&
      (video.contentId === undefined ||
        (Number.isSafeInteger(video.contentId) && Number(video.contentId) > 0)) &&
      (video.noteId === undefined ||
        (Number.isSafeInteger(video.noteId) && Number(video.noteId) > 0))
    );
  }
  const content = value.content as Record<string, unknown> | undefined;
  return typeof content?.type === "string" && typeof content.id === "number";
}

/**
 * 主窗口监听打开请求。多个主窗口同时在时只由获得焦点的那个响应：
 * 聚焦可能晚于消息到达，未聚焦时等一次 focus（1.5s 内）。
 */
export function listenMainWindowRequests(): () => void {
  const channel = new BroadcastChannel(CHANNEL);
  let pending: (() => void) | null = null;
  channel.onmessage = event => {
    const request: unknown = event.data;
    if (!isOpenRequest(request)) return;
    pending?.();
    if (document.hasFocus()) return void handle(request);
    const onFocus = () => {
      pending?.();
      void handle(request);
    };
    const timer = window.setTimeout(() => pending?.(), 1500);
    window.addEventListener("focus", onFocus, { once: true });
    pending = () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      pending = null;
    };
  };
  return () => {
    pending?.();
    channel.close();
  };
}
