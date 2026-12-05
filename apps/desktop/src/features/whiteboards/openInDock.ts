/**
 * 在右侧 AssistDock 宽分屏打开白板（支持与 PDF 左右并排伴理、摘录直落）：
 * 压进右栏历史栈，返回回到下面一层；独立窗口没有右栏，退回整页打开。
 */

import { pushAssistOverCurrent } from "@/app/assistOpen";
import { openPage } from "@/services/page-navigation";
import { isMainWindow } from "@/utils/window-role";

export const WHITEBOARD_DOCK_ID = "whiteboard";

export interface WhiteboardDockParams {
  whiteboardId: number;
  pageId?: number;
}

export async function openWhiteboardInDock(
  whiteboardId: number,
  options: { pageId?: number; available?: () => boolean } = {}
): Promise<void> {
  if (!Number.isSafeInteger(whiteboardId) || whiteboardId <= 0) {
    throw new Error("白板 ID 无效");
  }
  if (!isMainWindow()) {
    return openPage("whiteboard-detail", {
      id: whiteboardId,
      ...(options.pageId !== undefined ? { page: options.pageId } : {}),
    });
  }
  const params: WhiteboardDockParams = {
    whiteboardId,
    ...(options.pageId !== undefined ? { pageId: options.pageId } : {}),
  };
  if (!(await pushAssistOverCurrent({ view: WHITEBOARD_DOCK_ID, params }, options.available))) {
    throw new Error("已取消在右栏打开白板");
  }
}
