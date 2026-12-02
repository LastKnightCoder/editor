import {
  SHARE_IMAGE_TYPES,
  SHARE_LIMITS,
  SHARE_STYLE_TYPE,
  customPluginFilesCanonical,
  type PluginDeclaration,
  type PreparePublishRequest,
  type ResourceDeclaration,
  type ShareContentType,
  type ShareSourceKind,
} from "../contracts";
import { OPERATION_ID, digest, fail, integer, sha256Hex, text } from "./platform";

export type ObjectKind = "snapshot" | "image" | "style" | "plugin";
export interface Declared {
  sha256: string;
  size: number;
  mediaType: string;
  kind: ObjectKind;
}

/** 已核验的插件：中心插件来自中心发行，自定义插件按文件集合摘要不可变。 */
export type ResolvedPlugin =
  | {
      source: "center";
      id: string;
      version: string;
      mainSha256: string;
      nodeTypes: string[];
      manifest: Record<string, unknown> & {
        main: string;
        styles?: string;
        integrity: Record<string, string>;
      };
    }
  | {
      source: "custom";
      id: string;
      version: string;
      filesSha256: string;
      files: { path: string; sha256: string; size: number; mediaType: string }[];
      entry: string;
      styles?: string;
      nodeTypes: string[];
      manifest: Record<string, unknown>;
    };

export const CUSTOM_PLUGIN_TYPES = new Set([
  "text/javascript",
  "application/javascript",
  "text/css",
  "application/json",
  "application/wasm",
  "font/woff2",
  "font/woff",
  "font/ttf",
  "font/otf",
  ...SHARE_IMAGE_TYPES,
]);

const CONTENT_TYPES = new Set<ShareContentType>(["doc", "article", "card"]);
const SOURCE_KINDS = new Set<ShareSourceKind>(["project-item", "article", "card"]);
const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,49}$/;

export const relativePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 200 &&
  !value.startsWith("/") &&
  !value.includes("\\") &&
  value.split("/").every(part => part && part !== "." && part !== "..");

function array(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail(400, "INVALID_INPUT", `${field} 无效`);
  return value;
}
const record = (value: unknown, field: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(400, "INVALID_INPUT", `${field} 无效`);
  return value as Record<string, unknown>;
};
const nodeTypes = (value: unknown) =>
  array(value, "nodeTypes", 100).map(type => text(type, "nodeTypes", 100));

function resource(value: unknown): ResourceDeclaration {
  const item = record(value, "resources");
  const mediaType = item.mediaType;
  if (
    mediaType !== SHARE_STYLE_TYPE &&
    !(SHARE_IMAGE_TYPES as readonly unknown[]).includes(mediaType)
  )
    fail(415, "UNSUPPORTED_MEDIA_TYPE", "平台只托管图片，其他文件请自行上传并替换为公开链接", {
      mediaType,
    });
  const size = integer(item.size, "resources.size", 1, Number.MAX_SAFE_INTEGER);
  if (size > SHARE_LIMITS.imageMaxBytes)
    fail(413, "LIMIT_EXCEEDED", "单张图片不能超过 2 MB", { limit: SHARE_LIMITS.imageMaxBytes });
  return {
    sha256: digest(item.sha256, "resources.sha256"),
    size,
    mediaType: mediaType as ResourceDeclaration["mediaType"],
  };
}

function plugin(value: unknown): PluginDeclaration {
  const item = record(value, "plugins");
  const id = text(item.id, "plugins.id", 100);
  const version = text(item.version, "plugins.version", 50);
  if (!PLUGIN_ID.test(id) || !VERSION.test(version))
    fail(400, "INVALID_INPUT", "插件 ID 或版本无效");
  if (item.source === "center")
    return {
      source: "center",
      id,
      version,
      mainSha256: digest(item.mainSha256, "plugins.mainSha256"),
      ...(item.stylesSha256 === undefined
        ? {}
        : { stylesSha256: digest(item.stylesSha256, "plugins.stylesSha256") }),
      nodeTypes: nodeTypes(item.nodeTypes),
    };
  if (item.source !== "custom") fail(400, "INVALID_INPUT", "插件来源无效");
  const files = array(item.files, "plugins.files", 100).map(raw => {
    const file = record(raw, "plugins.files");
    if (!relativePath(file.path)) fail(400, "INVALID_INPUT", "插件文件路径无效");
    const mediaType = text(file.mediaType, "plugins.files.mediaType", 100);
    if (!CUSTOM_PLUGIN_TYPES.has(mediaType))
      fail(415, "UNSUPPORTED_MEDIA_TYPE", "插件文件类型不受支持", { path: file.path });
    return {
      path: file.path,
      sha256: digest(file.sha256, "plugins.files.sha256"),
      size: integer(file.size, "plugins.files.size", 1, SHARE_LIMITS.publishMaxNewBytes),
      mediaType,
    };
  });
  const paths = new Set(files.map(file => file.path));
  const entry = item.entry;
  const styles = item.styles;
  if (
    !files.length ||
    paths.size !== files.length ||
    typeof entry !== "string" ||
    !entry.endsWith(".js") ||
    !paths.has(entry)
  )
    fail(400, "INVALID_INPUT", "插件入口或文件清单无效");
  if (
    styles !== undefined &&
    (typeof styles !== "string" || !styles.endsWith(".css") || !paths.has(styles))
  )
    fail(400, "INVALID_INPUT", "插件样式无效");
  const manifest = record(item.manifest, "plugins.manifest");
  if (JSON.stringify(manifest).length > 65_536) fail(413, "LIMIT_EXCEEDED", "插件 manifest 过大");
  if (
    manifest.id !== id ||
    manifest.version !== version ||
    manifest.main !== entry ||
    manifest.styles !== styles
  )
    fail(400, "INVALID_INPUT", "插件 manifest 与声明不一致");
  return {
    source: "custom",
    id,
    version,
    files,
    entry,
    ...(styles === undefined ? {} : { styles }),
    nodeTypes: nodeTypes(item.nodeTypes),
    manifest,
  };
}

export function parsePrepare(input: Record<string, unknown>): PreparePublishRequest {
  const operationId = text(input.operationId, "operationId", 100);
  if (!OPERATION_ID.test(operationId)) fail(400, "INVALID_INPUT", "operationId 无效");
  const source = record(input.source, "source");
  if (!SOURCE_KINDS.has(source.kind as ShareSourceKind))
    fail(400, "INVALID_INPUT", "source.kind 无效");
  if (!CONTENT_TYPES.has(input.contentType as ShareContentType))
    fail(400, "INVALID_INPUT", "contentType 无效");
  const snapshot = record(input.snapshot, "snapshot");
  const snapshotSize = integer(snapshot.size, "snapshot.size", 1, Number.MAX_SAFE_INTEGER);
  if (snapshotSize > SHARE_LIMITS.snapshotMaxBytes)
    fail(413, "LIMIT_EXCEEDED", "正文快照不能超过 1 MB", { limit: SHARE_LIMITS.snapshotMaxBytes });
  const shareId = input.shareId === null ? null : text(input.shareId, "shareId", 64);
  const baseRevision =
    input.baseRevision === null
      ? null
      : integer(input.baseRevision, "baseRevision", 1, Number.MAX_SAFE_INTEGER);
  if ((shareId === null) !== (baseRevision === null))
    fail(400, "INVALID_INPUT", "shareId 与 baseRevision 必须同时提供");
  const plugins = array(input.plugins, "plugins", 50).map(plugin);
  if (new Set(plugins.map(item => item.id)).size !== plugins.length)
    fail(400, "INVALID_INPUT", "插件重复");
  return {
    operationId,
    shareId,
    baseRevision,
    source: {
      kind: source.kind as ShareSourceKind,
      sourceId: text(source.sourceId, "source.sourceId", 100),
      entityId: text(source.entityId, "source.entityId", 100),
    },
    contentType: input.contentType as ShareContentType,
    title: text(input.title, "title", 300),
    snapshot: { sha256: digest(snapshot.sha256, "snapshot.sha256"), size: snapshotSize },
    resources: array(input.resources, "resources", 500).map(resource),
    plugins,
  };
}

export const customFilesSha256 = (files: { path: string; sha256: string }[]) =>
  sha256Hex(customPluginFilesCanonical(files));

/** 汇总本次发布涉及的全部对象；同一摘要声明了不同大小视为无效输入。 */
export function declareObjects(
  input: PreparePublishRequest,
  custom: ResolvedPlugin[]
): Map<string, Declared> {
  const declared = new Map<string, Declared>();
  const add = (item: Declared) => {
    const previous = declared.get(item.sha256);
    if (previous && previous.size !== item.size)
      fail(400, "INVALID_INPUT", "同一摘要声明了不同大小", { sha256: item.sha256 });
    if (!previous) declared.set(item.sha256, item);
  };
  add({ ...input.snapshot, mediaType: "application/json", kind: "snapshot" });
  for (const item of input.resources)
    add({ ...item, kind: item.mediaType === SHARE_STYLE_TYPE ? "style" : "image" });
  for (const item of custom)
    if (item.source === "custom") for (const file of item.files) add({ ...file, kind: "plugin" });
  return declared;
}
