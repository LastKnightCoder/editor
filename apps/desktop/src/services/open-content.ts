import { getAudioNoteItemById } from "@/commands/audio-notes";
import { getDiaryMoment } from "@/commands/diary";
import { getProjectItemById } from "@/commands/project";
import { getVideoNoteItemById } from "@/commands/video-note-item";
import { normalizeEntityRefKind, type EntityRef } from "@/entity/ref";
import useSettingStore from "@/stores/useSettingStore";
import { EProjectItemType } from "@/types";
import { normalizeDiaryDay } from "@/utils/diary-day";
import { getPageNavigation, openPage } from "./page-navigation";
import { serializeEntityLocation, type EntityLocation } from "@/entity/locate";
import { locatePluginEntity } from "@/commands/plugin-entities";
import { PLUGIN_ENTITY_PAGE_KEY, pluginEntityKind } from "./plugin-entity-kinds";
import type { ContentEntityReference } from "@tau/db-schema/content-identities";

export type MediaNoteItemKind = "video-note-item" | "audio-note-item";

export const isMediaNoteItemKind = (value: string): value is MediaNoteItemKind =>
  value === "video-note-item" || value === "audio-note-item";

let mediaNoteOpenRequest = 0;

/** 打开音视频笔记条目：当前已在项目页查看同一条音视频时就地切换并定位，否则进入独立音视频详情页 */
export async function openMediaNoteItem(
  kind: MediaNoteItemKind,
  itemId: number,
  options: { at?: EntityLocation; ownerId?: number; available?: () => boolean } = {}
): Promise<boolean> {
  if (!Number.isSafeInteger(itemId) || itemId <= 0) throw new Error("内容 ID 无效");
  const request = ++mediaNoteOpenRequest;
  const current = getPageNavigation().navigator.current();
  const available = () =>
    request === mediaNoteOpenRequest &&
    options.available?.() !== false &&
    getPageNavigation().navigator.current() === current;
  if (!available()) return false;
  const database = useSettingStore.getState().setting.database.active;
  const ensureDatabase = () => {
    if (useSettingStore.getState().setting.database.active !== database) {
      throw new Error("数据库已切换，请重新打开内容");
    }
  };
  let ownerId = options.ownerId;
  if (ownerId === undefined) {
    if (kind === "video-note-item") {
      const item = await getVideoNoteItemById(itemId);
      ensureDatabase();
      if (!available()) return false;
      ownerId = item?.videoNoteId;
    } else {
      const item = await getAudioNoteItemById(itemId);
      ensureDatabase();
      if (!available()) return false;
      ownerId = item?.audioNoteId;
    }
  }
  if (!ownerId || !Number.isSafeInteger(ownerId) || ownerId <= 0) {
    throw new Error(kind === "video-note-item" ? "视频笔记不存在" : "音频笔记不存在");
  }
  const position = options.at ? { at: serializeEntityLocation(options.at) } : {};
  const itemParam = {
    ...(kind === "video-note-item" ? { videoNoteItemId: itemId } : { audioNoteItemId: itemId }),
    noteItemRequestId: crypto.randomUUID(),
  };
  const currentProjectId =
    current?.key === "project-detail" ? Number(current.params.id) : Number.NaN;
  const currentItemId =
    current?.key === "project-detail" ? Number(current.params.itemId) : Number.NaN;
  if (
    current?.key === "project-detail" &&
    Number.isSafeInteger(currentProjectId) &&
    currentProjectId > 0 &&
    Number.isSafeInteger(currentItemId) &&
    currentItemId > 0
  ) {
    const activeItem = await getProjectItemById(currentItemId);
    ensureDatabase();
    if (!available()) return false;
    const expectedType =
      kind === "video-note-item" ? EProjectItemType.VideoNote : EProjectItemType.AudioNote;
    if (activeItem?.projectItemType === expectedType && activeItem.refId === ownerId) {
      openPage("project-detail", {
        id: currentProjectId,
        itemId: currentItemId,
        ...itemParam,
        ...position,
      });
      return true;
    }
  }
  openPage(kind === "video-note-item" ? "video-note-detail" : "audio-note-detail", {
    id: ownerId,
    ...itemParam,
    ...position,
  });
  return true;
}

/** 打开一个实体对应的 Page；异步查询期间切库则放弃导航 */
export async function openEntity(
  ref: EntityRef,
  options: { at?: EntityLocation; compose?: boolean; reference?: ContentEntityReference } = {}
) {
  const position = options.at ? { at: serializeEntityLocation(options.at) } : {};
  const { kind, id } = ref;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("内容 ID 无效");
  const database = useSettingStore.getState().setting.database.active;
  const ensureDatabase = () => {
    if (useSettingStore.getState().setting.database.active !== database) {
      throw new Error("数据库已切换，请重新打开内容");
    }
  };
  switch (kind) {
    case "card":
      openPage("card-detail", { id, ...position });
      return;
    case "article":
      openPage("article-detail", {
        id,
        ...position,
        ...(options.compose ? { layout: "compose" } : {}),
      });
      return;
    case "project-item": {
      const current = getPageNavigation().navigator.current();
      const item = await getProjectItemById(options.reference ?? id);
      ensureDatabase();
      if (item && item.id !== id) throw new Error("项目引用身份已变化，请重新打开");
      if (!item?.projects.length) throw new Error("项目文档不存在或未归属项目");
      const currentProjectId =
        current?.key === "project-detail" ? Number(current.params.id) : undefined;
      const projectId =
        currentProjectId && item.projects.includes(currentProjectId)
          ? currentProjectId
          : item.projects[0];
      openPage("project-detail", {
        id: projectId,
        itemId: id,
        ...position,
        ...(options.compose ? { layout: "compose" } : {}),
      });
      return;
    }
    case "diary-moment": {
      const moment = await getDiaryMoment(id);
      ensureDatabase();
      if (!moment) throw new Error("碎碎念不存在");
      openPage("diary", {
        date: normalizeDiaryDay(moment.entryDate, moment.createTime),
        moment: String(moment.id),
        ...position,
      });
      return;
    }
    case "plugin-entity": {
      const entity = await locatePluginEntity(database, id);
      ensureDatabase();
      if (!entity) throw new Error("内容不存在");
      // 插件在运行就进入插件声明的页面，否则打开宿主的只读页
      const kind = pluginEntityKind(entity.pluginId, entity.kind);
      if (kind) return kind.open(entity, position.at);
      openPage(PLUGIN_ENTITY_PAGE_KEY, { id, ...position });
      return;
    }
  }
}

/** 按正文实体类型打开内容 */
export async function openContent(type: string, id: number, reference?: ContentEntityReference) {
  if (isMediaNoteItemKind(type)) {
    await openMediaNoteItem(type, id);
    return;
  }
  const kind = normalizeEntityRefKind(type);
  if (!kind) throw new Error(`暂不支持打开此内容类型：${type}`);
  await openEntity({ kind, id }, { reference });
}
