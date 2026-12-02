/**
 * 在右栏打开正文实体（卡片、文章、项目文档、日记）：压进右栏历史栈，可以叠放，返回回到下面一层。
 * 独立窗口里没有右栏，改为在页面中打开。
 */

import { pushAssistOverCurrent } from "@/app/assistOpen";
import type { EntityRef } from "@/entity/ref";
import { serializeEntityLocation, type EntityLocation } from "@/entity/locate";
import { openEntity } from "@/services/open-content";
import { isMainWindow } from "@/utils/window-role";
import type { DockContentKind } from "../editor-window/documentDrivers";

export const CONTENT_DOCK_ID = "content";

export interface ContentDockParams {
  kind: DockContentKind;
  id: number;
  /** 打开后定位到的位置（serializeEntityLocation 的结果） */
  at?: string;
}

const DOCK_KINDS = new Set<string>(["card", "article", "project-item", "diary-moment"]);

export const isDockContentKind = (kind: string): kind is DockContentKind => DOCK_KINDS.has(kind);

export async function openContentInDock(
  ref: EntityRef,
  options: { at?: EntityLocation; available?: () => boolean } = {}
) {
  if (!Number.isSafeInteger(ref.id) || ref.id <= 0) throw new Error("内容 ID 无效");
  if (!isDockContentKind(ref.kind)) throw new Error("这类内容不能在右栏打开");
  if (!isMainWindow()) return openEntity(ref, options.at ? { at: options.at } : {});
  const params: ContentDockParams = {
    kind: ref.kind,
    id: ref.id,
    ...(options.at && { at: serializeEntityLocation(options.at) }),
  };
  if (!(await pushAssistOverCurrent({ view: CONTENT_DOCK_ID, params }, options.available)))
    throw new Error("已取消在右栏打开");
}
