import { assertContentNodes } from "@tau/plugins/content-input";
import {
  CLIP_IMAGE_MAX_BYTES,
  CLIP_ENGINES,
  CLIP_TARGETS,
  HIGHLIGHT_COLORS,
  type ClipUploadImageParams,
  type ClipStartParams,
  type ClipOpenParams,
  type ClipEngine,
  type ClipTargetKind,
  type ClipAnnotationSnapshot,
  type HighlightColor,
} from "@tau/shared/browser-companion";
import { normalizeWebPageUrl, WEB_PAGE_LIMITS } from "@/entity/excerpt/web";
export function validateClipUploadImageParams(raw: unknown): ClipUploadImageParams {
  const value = (raw ?? {}) as Record<string, unknown>;
  if (typeof value.dataBase64 !== "string" || !value.dataBase64) {
    throw new Error("图片数据无效");
  }
  if (
    value.dataBase64.length > Math.ceil(CLIP_IMAGE_MAX_BYTES / 3) * 4 ||
    value.dataBase64.length % 4 !== 0 ||
    /[^A-Za-z0-9+/=]/.test(value.dataBase64) ||
    !/^[^=]*={0,2}$/.test(value.dataBase64)
  )
    throw new Error("图片数据无效或超过单图限制");
  return {
    contextId: requireId(value.contextId),
    dataBase64: value.dataBase64,
    mimeType: typeof value.mimeType === "string" ? value.mimeType : "",
    fileName: "clip-image",
  };
}

export function validateClipStartParams(raw: unknown): ClipStartParams {
  const value = (raw ?? {}) as Record<string, unknown>;
  const url = normalizeWebPageUrl(String(value.url ?? ""));
  if (!url) throw new Error("url 必须是 http(s) 地址");
  if (typeof value.html !== "string" || !value.html.trim()) {
    throw new Error("网页正文为空，无法剪藏");
  }
  if (!(CLIP_TARGETS as readonly unknown[]).includes(value.target)) {
    throw new Error("不支持的保存目标");
  }
  if (!(CLIP_ENGINES as readonly unknown[]).includes(value.engine)) {
    throw new Error("不支持的剪藏方式");
  }
  const target = value.target as ClipTargetKind;
  const engine = value.engine as ClipEngine;
  const title =
    typeof value.title === "string" ? value.title.trim().slice(0, WEB_PAGE_LIMITS.titleChars) : "";

  const optionalPositiveInt = (input: unknown): number | undefined => {
    if (input === undefined || input === null) return undefined;
    if (typeof input !== "number" || !Number.isSafeInteger(input) || input <= 0)
      throw new Error("剪藏目标编号无效");
    return input;
  };

  const projectId = optionalPositiveInt(value.projectId);
  const parentProjectItemId = optionalPositiveInt(value.parentProjectItemId);
  const notebookId = optionalPositiveInt(value.notebookId);
  const updateEntityId = optionalPositiveInt(value.updateEntityId);

  if (target === "project" && !projectId && !updateEntityId) {
    throw new Error("请选择要保存到的项目");
  }
  if (target === "notebook" && !notebookId && !updateEntityId) {
    throw new Error("请选择要保存到的 Notebook");
  }

  if (value.html.length > 8 * 1024 * 1024) throw new Error("网页正文过大");
  if (value.noteNodes !== undefined) {
    assertContentNodes(value.noteNodes);
    if (JSON.stringify(value.noteNodes).length > 2 * 1024 * 1024) throw new Error("笔记太长了");
  }
  const tags = Array.isArray(value.tags)
    ? value.tags
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map(item => item.trim().slice(0, 80))
        .slice(0, 30)
    : undefined;

  const annotations: ClipAnnotationSnapshot[] | undefined = Array.isArray(value.annotations)
    ? value.annotations
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as { text?: unknown }).text === "string"
        )
        .map(item => ({
          color: (HIGHLIGHT_COLORS as readonly unknown[]).includes(item.color)
            ? (item.color as HighlightColor)
            : ("yellow" as HighlightColor),
          text: String(item.text).slice(0, WEB_PAGE_LIMITS.quoteChars),
          note: typeof item.note === "string" ? item.note.slice(0, WEB_PAGE_LIMITS.noteChars) : "",
        }))
    : undefined;

  const imageMap: Record<string, string> | undefined =
    value.imageMap && typeof value.imageMap === "object" && !Array.isArray(value.imageMap)
      ? Object.fromEntries(
          Object.entries(value.imageMap as Record<string, unknown>).filter(
            (entry): entry is [string, string] =>
              typeof entry[0] === "string" &&
              typeof entry[1] === "string" &&
              entry[0].length < 4000 &&
              entry[1].length < 4000
          )
        )
      : undefined;

  return {
    contextId: requireId(value.contextId),
    taskId: requireId(value.taskId),
    url,
    title,
    html: value.html,
    target,
    engine,
    translateToChinese: value.translateToChinese === true,
    projectId,
    parentProjectItemId,
    notebookId,
    tags,
    updateEntityId,
    annotations,
    noteNodes: Array.isArray(value.noteNodes) ? value.noteNodes : undefined,
    imageMap,
  };
}

export function validateClipOpenParams(raw: unknown): ClipOpenParams {
  const value = (raw ?? {}) as Record<string, unknown>;
  if (!(CLIP_TARGETS as readonly unknown[]).includes(value.target)) {
    throw new Error("目标类型无效");
  }
  const entityId = Number(value.entityId);
  if (!Number.isSafeInteger(entityId) || entityId <= 0) {
    throw new Error("目标条目无效");
  }
  const containerId =
    value.containerId !== undefined &&
    Number.isSafeInteger(Number(value.containerId)) &&
    Number(value.containerId) > 0
      ? Number(value.containerId)
      : undefined;
  return {
    target: value.target as ClipTargetKind,
    entityId,
    containerId,
    contextId: typeof value.contextId === "string" ? requireId(value.contextId) : undefined,
    connectionId:
      typeof value.connectionId === "string" ? requireId(value.connectionId) : undefined,
  };
}

const requireId = (value: unknown): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value))
    throw new Error("剪藏请求身份无效，请刷新目标");
  return value;
};
