import {
  prepareWhiteboardContract,
  type WhiteboardContractDefinition,
  type PreparedWhiteboardContract,
} from "@tau/db-schema/content-contracts";
import { matchesCanvasContract, type WhiteboardCanvasType } from "./types";

interface BuiltinSpec extends Omit<WhiteboardContractDefinition, "type" | "dataVersion"> {
  data: readonly string[];
  transient?: readonly string[];
  body?: string;
}
const common = ["groupId", "resizable", "autoHeight", "sketch", "flipX", "flipY", "locked"];
/** 仅分类宿主已知字段；未知插件仍由其精确契约处理。 */
const specs: Readonly<Record<string, BuiltinSpec>> = {
  richtext: {
    // background/topColor 是旧版外观字段，只读投影给 resolveTextStyle 换算
    data: [
      "maxWidth",
      "maxHeight",
      "resized",
      "variant",
      "tone",
      "fontScale",
      "readonly",
      "background",
      "topColor",
    ],
    transient: ["autoFocus"],
    body: "content",
    structure: { text: "richtext", joins: ["layout"], reference: "entity" },
  },
  geometry: {
    data: [
      "geometryType",
      "theme",
      "color",
      "fill",
      "fillOpacity",
      "stroke",
      "strokeWidth",
      "strokeOpacity",
      "fillStyle",
      "paths",
      "extraInfo",
      "fontScale",
      "text",
    ],
    body: "text.content",
    structure: { text: "richtext" },
  },
  arrow: {
    data: [
      "lineType",
      "source",
      "target",
      "points",
      "lineWidth",
      "dashed",
      "dashArray",
      "animated",
      "animationSpeed",
      "midPoint",
      "waypoints",
      "fontScale",
      "themeColorId",
    ],
    body: "description",
    structure: { text: "richtext", canBeContained: false },
  },
  "mind-node": {
    data: [
      "direction",
      "isLeftFold",
      "isRightFold",
      "themeId",
      "themeStyle",
      "layout",
      "theme",
      "background",
      "border",
      "textColor",
      "contentTitle",
      "summaryRange",
      "boundaries",
    ],
    transient: [
      "defaultFocus",
      "actualHeight",
      "level",
      "childrenHeight",
      "leftChildrenHeight",
      "rightChildrenHeight",
      "contentId",
    ],
    body: "text",
    structure: { text: "richtext", container: "free", reference: "entity" },
  },
  column: {
    data: ["title", "color", "collapsed", "padding", "gap", "minWidth", "maxWidth"],
    transient: [
      "isChildDraggingOver",
      "dropIndex",
      "draggingChildId",
      "draggingPosition",
      "dropPlaceholderHeight",
    ],
    collaboration: { textFields: ["title"] },
    structure: { container: "layout", canBeContained: true },
  },
  frame: {
    data: [
      "title",
      "titlePosition",
      "backgroundColor",
      "borderColor",
      "borderWidth",
      "borderRadius",
      "borderStyle",
      "padding",
      "containmentPolicy",
      "removalPolicy",
      "autoResize",
      "minWidth",
      "minHeight",
    ],
    transient: ["isChildMoveIn"],
    collaboration: { textFields: ["title"] },
    structure: { container: "free" },
  },
  handwrite: { data: ["points", "outline", "segmented"], structure: { container: "free" } },
  "host.whiteboard.stroke-segment": { data: ["points"] },
  image: {
    data: [
      "src",
      "naturalWidth",
      "naturalHeight",
      "showDescription",
      "description",
      "descriptionPosition",
      "descriptionAlignment",
      "descriptionStyle",
      "shadowSize",
    ],
    collaboration: { textFields: ["description"] },
    resources: [{ path: "src", kind: "image" }],
    structure: { joins: ["layout"] },
  },
  audio: {
    data: ["src", "duration", "title", "isFromTTS", "ttsText"],
    collaboration: { textFields: ["title", "ttsText"] },
    resources: [{ path: "src", kind: "audio" }],
    structure: { joins: ["layout"] },
  },
  video: {
    data: ["src", "naturalWidth", "naturalHeight", "metaInfo"],
    transient: ["videoNoteId"],
    resources: [{ path: "src", kind: "video" }],
    structure: { joins: ["layout"], reference: "entity" },
  },
  webview: {
    data: ["url", "sourceType"],
    resources: [{ path: "url", kind: "file" }],
    structure: { joins: ["layout"] },
  },
  document: {
    data: ["title"],
    transient: ["entityRef"],
    collaboration: { textFields: ["title"] },
    structure: { reference: "entity", joins: ["layout"] },
  },
  excerpt: {
    data: ["source", "quote", "note", "color", "sourceTitle", "imageUrl"],
    resources: [{ path: "imageUrl", kind: "image" }],
    structure: { joins: ["layout"] },
  },
  whiteboard: {
    data: [
      "description",
      "snapshot",
      "maxWidth",
      "maxHeight",
      "resized",
      "fill",
      "fillOpacity",
      "theme",
    ],
    resources: [{ path: "snapshot", kind: "image" }],
    structure: { reference: "entity", joins: ["layout"] },
  },
};
export async function prepareBuiltinWhiteboardTypes(): Promise<{
  types: Record<string, WhiteboardCanvasType>;
  prepared: readonly PreparedWhiteboardContract[];
}> {
  const types: Record<string, WhiteboardCanvasType> = {};
  const prepared = await Promise.all(
    Object.entries(specs).map(async ([type, spec]) => {
      const entry = await prepareWhiteboardContract("host.whiteboard", {
        type,
        dataVersion: type === "column" || type === "excerpt" ? 2 : 1,
        collaboration: spec.collaboration,
        resources: spec.resources,
        structure: spec.structure,
      });
      const previous =
        type === "column" || type === "excerpt"
          ? await prepareWhiteboardContract("host.whiteboard", {
              type,
              dataVersion: 1,
              collaboration: spec.collaboration,
              resources: type === "excerpt" ? undefined : spec.resources,
              structure:
                type === "column" ? { ...spec.structure, canBeContained: false } : spec.structure,
            })
          : undefined;
      types[type] = {
        contractId: entry.id,
        ...(previous ? { previousContractIds: [previous.id] } : {}),
        dataProperties: [...common, ...spec.data],
        ...(type === "mind-node" ? { recordProperties: ["boundaries"] } : {}),
        transientProperties: spec.transient,
        bodyProperty: spec.body,
      };
      return previous ? [previous, entry] : [entry];
    })
  );
  return { types, prepared: prepared.flat() };
}
/** 同一字段映射供活动画布与只读示意图使用，不推断未知契约。 */
export function canvasFields(
  node: {
    contractId: string;
    data: Readonly<Record<string, unknown>>;
    body?: unknown;
    entity?: { kind: string };
  },
  codec?: WhiteboardCanvasType
): Record<string, unknown> {
  if (!codec || !matchesCanvasContract(codec, node.contractId)) return {};
  const result = Object.fromEntries(
    (codec.dataProperties ?? [])
      .filter(key => Object.hasOwn(node.data, key))
      .map(key => [key, node.data[key]])
  );
  // 引用正文由宿主加载，板内空槽不能作为其内容快照。
  if (codec.bodyProperty && node.body !== undefined && node.entity?.kind !== "content") {
    const path = codec.bodyProperty.split(".");
    let current = result;
    for (const key of path.slice(0, -1)) {
      current[key] = { ...((current[key] as Record<string, unknown>) ?? {}) };
      current = current[key] as Record<string, unknown>;
    }
    current[path[path.length - 1]] = node.body;
  }
  return result;
}
