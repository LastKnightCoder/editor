/**
 * 在右栏打开视频预览：盖在当前视图之上（对话可返回），再点同一视频的其他引用只换参数。
 * 独立窗口没有右栏，改为去视频所在页面。
 */

import { pushAssistOverCurrent } from "@/app/assistOpen";
import { useShellStore } from "@/app/shellStore";
import { toast } from "@tau/ui";
import {
  setVideoPreviewHandler,
  type VideoLocateFrom,
} from "@/editor-extensions/video-ref/locator";
import { openVideoPage } from "@/editor-extensions/video-ref/openVideoPage";
import type { VideoOrigin, VideoSourceRef } from "@/types/video-source";
import { isMainWindow } from "@/utils/window-role";
import { videoNoteShareTranslator } from "./i18n";

export const VIDEO_DOCK_ID = "video";

export interface VideoDockParams {
  source: VideoSourceRef;
  time: number;
  contentId?: number;
  keyboard?: boolean;
  origin?: VideoOrigin;
}

/** 关闭预览后焦点回到打开它的引用 */
let returnFocus: Pick<VideoLocateFrom, "element" | "restoreFocus"> | null = null;
export const discardVideoDockFocus = () => {
  returnFocus = null;
};

const unsubscribe = useShellStore.subscribe((state, previous) => {
  if (
    !previous.assistStack.some(entry => entry.view === VIDEO_DOCK_ID) ||
    state.assistStack.some(entry => entry.view === VIDEO_DOCK_ID)
  )
    return;
  const target = returnFocus;
  returnFocus = null;
  if (!target?.element) return;
  requestAnimationFrame(() => {
    if (useShellStore.getState().assistStack.some(entry => entry.view === VIDEO_DOCK_ID)) return;
    if (
      !target.element?.isConnected ||
      !target.element.getClientRects().length ||
      target.element.closest("[inert]")
    )
      return;
    if (target.restoreFocus) target.restoreFocus();
    else target.element.focus();
  });
});
import.meta.hot?.dispose(unsubscribe);

export async function openVideoDock(source: VideoSourceRef, time: number, from: VideoLocateFrom) {
  if (!isMainWindow()) return openVideoPage(source, time, from.contentId);
  const target = { element: from.element, restoreFocus: from.restoreFocus };
  returnFocus = target;
  const params: VideoDockParams = {
    source,
    time,
    ...(from.contentId ? { contentId: from.contentId } : {}),
    ...(from.keyboard ? { keyboard: true } : {}),
    ...(from.origin ? { origin: from.origin } : {}),
  };
  try {
    if (!(await pushAssistOverCurrent({ view: VIDEO_DOCK_ID, params })) && returnFocus === target)
      returnFocus = null;
  } catch (error) {
    if (returnFocus === target) returnFocus = null;
    console.error("[video-ref] 打开预览失败", error);
    toast.error(videoNoteShareTranslator.t("error.open"));
  }
}

setVideoPreviewHandler(openVideoDock);
