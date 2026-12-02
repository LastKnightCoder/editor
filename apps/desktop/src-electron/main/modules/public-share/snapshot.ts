/**
 * 单篇公开分享快照：冻结正文、把本地图片改写为平台托管资源地址并收集字节，
 * 外链原样保留，不能托管的本地文件和未上传的插件块替换为占位节点并记入 omitted。
 * 只处理 JSON 与已验证的插件包，不执行插件代码。
 */
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { basename } from "node:path";
import {
  BUILTIN_CONTENT_RESOURCES,
  contentResourceSlots,
  mergeContentResources,
  type ContentResourceDeclarations,
  type ContentResourceKind,
} from "@tau/db-schema/content-resources";
import type { LibraryResourceContext } from "@tau/shared/resource-path";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { PUBLISHED_HOST_ELEMENT_TYPES } from "@tau/plugins/publish-data";
import {
  SHARE_LIMITS,
  SHARE_OMITTED_NODE_TYPE,
  SHARE_PROTOCOL_VERSION,
  SHARE_RESOURCE_SCHEME,
  SHARE_STYLE_TYPE,
  customPluginFilesCanonical,
  type LockedPlugin,
  type PluginDeclaration,
  type ResourceDeclaration,
  type ShareContentType,
  type ShareImageType,
  type ShareOmittedNode,
  type ShareSnapshot,
} from "@tau/share-cloudflare/contracts";
import type { PublishPluginSnapshot } from "../../services/plugin-publish";
import type { ShareUnsupportedReason, ShareUnsupportedView } from "@/types/public-share";
import { localImagePath, readLocalImage } from "../publish-images";

export const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

type SnapshotPlugin = PublishPluginSnapshot["plugins"][number];

/** 插件的分发来源：中心安装且版本一致的走中心发行，其余按本地扩展上传。 */
export interface SharePluginCandidate {
  plugin: SnapshotPlugin;
  source: "center" | "custom";
}

export interface ShareSnapshotInput {
  contentType: ShareContentType;
  title: string;
  /** 已解析过站内引用的 Slate 正文（不会被修改）。 */
  content: readonly unknown[];
  declarations?: ContentResourceDeclarations;
  resourceContext?: LibraryResourceContext;
  builtinTypes?: readonly string[];
  plugins: readonly SharePluginCandidate[];
  /** 决定上传构建产物的本地扩展 ID；不在其中的本地扩展块替换为占位。 */
  uploadPlugins: ReadonlySet<string>;
  /** 正文伴生样式编译（如 custom-block 的 Tailwind 源码），缺省不生成。 */
  compileStyles?: (sources: { code: string; extension: "tsx" | "html" }[]) => Promise<string>;
  now: number;
}

export interface ShareObject {
  sha256: string;
  size: number;
  mediaType: string;
  bytes: Uint8Array;
}

export interface ShareHostedResource extends ShareObject {
  mediaType: ShareImageType | typeof SHARE_STYLE_TYPE;
  label: string;
  references: number;
}

export interface SharePluginUsage {
  id: string;
  name: string;
  version: string;
  source: "center" | "custom";
  nodeCount: number;
  included: boolean;
  /** 自定义上传的构建文件字节合计。 */
  size: number;
}

export interface BuiltShareSnapshot {
  snapshot: ShareSnapshot;
  snapshotObject: ShareObject;
  /** 去掉 createdAt 后的规范化快照摘要，用于判断与已发布版本是否相同。 */
  contentSha256: string;
  /** 图片与正文样式。 */
  resources: ShareHostedResource[];
  plugins: SharePluginUsage[];
  declarations: { resources: ResourceDeclaration[]; plugins: PluginDeclaration[] };
  /** 自定义插件文件，按摘要上传。 */
  pluginObjects: ShareObject[];
  unsupported: ShareUnsupportedView[];
  external: { count: number; hosts: string[] };
  missingTypes: string[];
  styleBytes: number;
}

/** 键排序后的 JSON，键序不同但内容相同的正文得到同一结果。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const fields = entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 比较用摘要：createdAt 每次生成都会变，不参与比较。 */
export function snapshotContentDigest(snapshot: ShareSnapshot): string {
  const { createdAt: _createdAt, ...rest } = snapshot;
  return sha256(canonicalJson(rest));
}

const DATA_OR_PROTOCOL_RELATIVE = /^(?:data:|\/\/)/i;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOCAL_SERVER_PORT = "24678";
/** 本机文件协议与 Windows 盘符路径按本地文件处理，其他协议（mailto: 等）原样保留。 */
const LOCAL_PROTOCOL = /^(?:file:|ltoh:|[a-z]:[\\/])/i;

const startsWith = (bytes: Uint8Array, signature: readonly number[], at = 0) =>
  bytes.length >= at + signature.length &&
  signature.every((byte, index) => bytes[at + index] === byte);
const ascii = (value: string) => [...value].map(char => char.charCodeAt(0));

/** 按文件头判断平台托管的图片类型；扩展名不可信，服务端同样按文件头核对。 */
export function sniffImageType(bytes: Uint8Array): ShareImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  if (/<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096)))) return "image/svg+xml";
  return null;
}

function labelOf(url: string): string {
  const raw = url.split(/[?#]/)[0];
  let name = basename(raw.replace(/\\/g, "/")) || raw;
  try {
    name = decodeURIComponent(name);
  } catch {
    // 保留原始文件名
  }
  return name.slice(0, 120) || url.slice(0, 120);
}

type Classified =
  | { kind: "keep" }
  | { kind: "external"; host: string }
  | { kind: "hosted"; sha256: string }
  | { kind: "unsupported"; view: ShareUnsupportedView };

function failureReason(error: unknown): ShareUnsupportedReason {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return "missing";
  if (code === "EACCES" || code === "EPERM" || code === "EISDIR") return "unreadable";
  if (error instanceof Error && error.message.includes("超出")) return "outside";
  return "missing";
}

const omittedNode = (kind: ShareOmittedNode["kind"], label: string): ShareOmittedNode => ({
  type: SHARE_OMITTED_NODE_TYPE,
  kind,
  label,
  children: [{ text: "" }],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isElement = (value: unknown): value is Record<string, unknown> & { type: string } =>
  isRecord(value) && typeof value.type === "string" && Array.isArray(value.children);

const pluginName = (plugin: SnapshotPlugin) => {
  const name = (plugin.artifact.manifest as { name?: unknown }).name;
  return typeof name === "string" && name.trim() ? name.trim() : plugin.artifact.manifest.id;
};

/** 中心插件声明用包内完整性记录（即本机安装字节摘要），自定义插件按实际文件上传。 */
function pluginFiles(plugin: SnapshotPlugin) {
  const { manifest, code, css } = plugin.artifact;
  const files: (ShareObject & { path: string })[] = [];
  const add = (path: string, content: string, mediaType: string) => {
    const bytes = Buffer.from(content, "utf8");
    files.push({ path, sha256: sha256(bytes), size: bytes.length, mediaType, bytes });
  };
  add(manifest.main, code, "text/javascript");
  if (manifest.styles && css !== undefined) add(manifest.styles, css, "text/css");
  return files;
}

export async function buildShareSnapshot(input: ShareSnapshotInput): Promise<BuiltShareSnapshot> {
  const declarations = mergeContentResources(input.declarations ?? {}, BUILTIN_CONTENT_RESOURCES);
  const builtin = new Set([...(input.builtinTypes ?? []), ...PUBLISHED_HOST_ELEMENT_TYPES]);
  const owners = new Map<string, SharePluginCandidate>();
  const byId = new Map<string, SharePluginCandidate>();
  for (const candidate of input.plugins) {
    byId.set(candidate.plugin.artifact.manifest.id, candidate);
    for (const type of candidate.plugin.nodeTypes) owners.set(type, candidate);
  }

  const hosted = new Map<string, ShareHostedResource>();
  const sourceResults = new Map<string, Classified>();
  const unsupported: ShareUnsupportedView[] = [];
  const unsupportedKeys = new Set<string>();
  const externalHosts = new Set<string>();
  let externalCount = 0;
  const usage = new Map<string, SharePluginUsage>();
  const missingTypes = new Set<string>();
  const omitted: ShareSnapshot["omitted"] = [];
  const styleSources: { code: string; extension: "tsx" | "html" }[] = [];
  const styleKeys = new Set<string>();

  const classify = (url: string, kind: ContentResourceKind): Classified => {
    const source = url.trim();
    if (
      !source ||
      source.startsWith(SHARE_RESOURCE_SCHEME) ||
      DATA_OR_PROTOCOL_RELATIVE.test(source)
    )
      return source.startsWith("//")
        ? { kind: "external", host: source.slice(2).split("/")[0] }
        : { kind: "keep" };
    const cached = sourceResults.get(source);
    if (cached) return cached;
    const result = classifyUncached(source, kind);
    sourceResults.set(source, result);
    return result;
  };

  const classifyUncached = (source: string, kind: ContentResourceKind): Classified => {
    const label = labelOf(source);
    const unsupportedOf = (
      reason: ShareUnsupportedReason,
      size: number | null = null
    ): Classified => ({
      kind: "unsupported",
      view: { label, kind, reason, size },
    });
    if (/^https?:/i.test(source)) {
      let url: URL;
      try {
        url = new URL(source);
      } catch {
        return { kind: "keep" };
      }
      if (!LOCAL_HOSTS.has(url.hostname)) return { kind: "external", host: url.hostname };
      if (url.port !== LOCAL_SERVER_PORT) return unsupportedOf("local-server");
    } else if (/^blob:/i.test(source)) return unsupportedOf("temporary");
    else if (/^[a-z][a-z0-9+.-]*:/i.test(source) && !LOCAL_PROTOCOL.test(source))
      return { kind: "keep" };
    if (kind !== "image") {
      let size: number | null = null;
      try {
        if (input.resourceContext)
          size = statSync(resolveLibraryResourcePath(source, input.resourceContext)).size;
      } catch {
        // 读不到时只显示名称
      }
      return unsupportedOf(kind, size);
    }
    let bytes: Buffer;
    try {
      const path = localImagePath(source, input.resourceContext);
      if (path === null) return { kind: "keep" };
      bytes = readLocalImage(path);
    } catch (error) {
      return unsupportedOf(failureReason(error));
    }
    if (!bytes.length) return unsupportedOf("empty", 0);
    const mediaType = sniffImageType(bytes);
    if (!mediaType) return unsupportedOf("format", bytes.length);
    if (bytes.length > SHARE_LIMITS.imageMaxBytes) return unsupportedOf("too-large", bytes.length);
    const digest = sha256(bytes);
    if (!hosted.has(digest))
      hosted.set(digest, {
        sha256: digest,
        size: bytes.length,
        mediaType,
        bytes,
        label,
        references: 0,
      });
    return { kind: "hosted", sha256: digest };
  };

  /** 返回替换后的节点；资源字段原地改写在已克隆的副本上。 */
  const visitElement = (node: Record<string, unknown> & { type: string }): unknown => {
    const owner = owners.get(node.type);
    if (owner) {
      const id = owner.plugin.artifact.manifest.id;
      let entry = usage.get(id);
      if (!entry) {
        const included = owner.source === "center" || input.uploadPlugins.has(id);
        entry = {
          id,
          name: pluginName(owner.plugin),
          version: owner.plugin.artifact.manifest.version,
          source: owner.source,
          nodeCount: 0,
          included,
          size:
            owner.source === "custom"
              ? pluginFiles(owner.plugin).reduce((sum, file) => sum + file.size, 0)
              : 0,
        };
        usage.set(id, entry);
      }
      entry.nodeCount++;
      if (!entry.included) {
        omitted.push({ kind: "plugin", label: entry.name });
        return omittedNode("plugin", entry.name);
      }
      for (const style of owner.plugin.styleSources ?? []) {
        const code = style.type === node.type ? node[style.field] : undefined;
        if (typeof code !== "string" || !code.trim()) continue;
        const key = `${style.language}::${code.trim()}`;
        if (styleKeys.has(key)) continue;
        styleKeys.add(key);
        styleSources.push({ code: code.trim(), extension: style.language as "tsx" | "html" });
      }
    } else if (!builtin.has(node.type)) missingTypes.add(node.type);

    const pending: { slotOwner: Record<string, unknown>; field: string; sha: string }[] = [];
    let blocked: ShareUnsupportedView | undefined;
    for (const slot of contentResourceSlots(node, declarations[node.type])) {
      const fields = [slot.field, ...(slot.spec.preview ? [slot.spec.preview] : [])];
      for (const field of fields) {
        const value = slot.owner[field];
        if (typeof value !== "string" || !value) continue;
        const result = classify(value, slot.spec.kind);
        if (result.kind === "external") {
          externalCount++;
          if (result.host) externalHosts.add(result.host);
        } else if (result.kind === "hosted")
          pending.push({ slotOwner: slot.owner, field, sha: result.sha256 });
        else if (result.kind === "unsupported") {
          const key = `${result.view.kind}\0${result.view.label}\0${result.view.reason}`;
          if (!unsupportedKeys.has(key)) {
            unsupportedKeys.add(key);
            unsupported.push(result.view);
          }
          blocked ??= result.view;
        }
      }
    }
    if (blocked) {
      omitted.push({ kind: "media", label: blocked.label });
      return omittedNode("media", blocked.label);
    }
    for (const { slotOwner, field, sha } of pending) {
      slotOwner[field] = SHARE_RESOURCE_SCHEME + sha;
      hosted.get(sha)!.references++;
    }
    walkFields(node);
    return node;
  };

  const walkArray = (items: unknown[]) => {
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (isElement(item)) items[index] = visitElement(item);
      else if (Array.isArray(item)) walkArray(item);
      else if (isRecord(item)) walkFields(item);
    }
  };
  // 插件节点可能把子文档放在 children 以外的字段里，按值递归查找。
  const walkFields = (object: Record<string, unknown>) => {
    for (const value of Object.values(object)) {
      if (Array.isArray(value)) walkArray(value);
      else if (isElement(value)) visitElement(value);
      else if (isRecord(value)) walkFields(value);
    }
  };

  const content = structuredClone(input.content) as unknown[];
  walkArray(content);

  // 只统计实际出现在快照里的资源（被占位替换的节点不再引用）。
  const resources = [...hosted.values()].filter(resource => resource.references > 0);
  let styleBytes = 0;
  const contentStyles: ShareSnapshot["contentStyles"] = [];
  if (styleSources.length && input.compileStyles) {
    const css = await input.compileStyles(styleSources);
    if (css.trim()) {
      const bytes = Buffer.from(css, "utf8");
      const digest = sha256(bytes);
      resources.push({
        sha256: digest,
        size: bytes.length,
        mediaType: SHARE_STYLE_TYPE,
        bytes,
        label: "styles.css",
        references: 1,
      });
      contentStyles.push({ sha256: digest });
      styleBytes = bytes.length;
    }
  }

  const locks: LockedPlugin[] = [];
  const pluginDeclarations: PluginDeclaration[] = [];
  const pluginObjects: ShareObject[] = [];
  for (const entry of usage.values()) {
    if (!entry.included) continue;
    const { plugin } = byId.get(entry.id)!;
    const { manifest } = plugin.artifact;
    if (entry.source === "center") {
      const mainSha256 = manifest.integrity[manifest.main];
      const stylesSha256 = manifest.styles ? manifest.integrity[manifest.styles] : undefined;
      pluginDeclarations.push({
        source: "center",
        id: entry.id,
        version: entry.version,
        mainSha256,
        ...(stylesSha256 ? { stylesSha256 } : {}),
        nodeTypes: [...plugin.nodeTypes],
      });
      locks.push({ source: "center", id: entry.id, version: entry.version, mainSha256 });
      continue;
    }
    const files = pluginFiles(plugin);
    const styles = files.find(file => file.path === manifest.styles)?.path;
    pluginDeclarations.push({
      source: "custom",
      id: entry.id,
      version: entry.version,
      files: files.map(({ path, sha256, size, mediaType }) => ({ path, sha256, size, mediaType })),
      entry: manifest.main,
      ...(styles ? { styles } : {}),
      nodeTypes: [...plugin.nodeTypes],
      manifest: styles ? manifest : { ...manifest, styles: undefined },
    });
    locks.push({
      source: "custom",
      id: entry.id,
      version: entry.version,
      filesSha256: sha256(customPluginFilesCanonical(files)),
    });
    for (const { sha256: digest, size, mediaType, bytes } of files)
      pluginObjects.push({ sha256: digest, size, mediaType, bytes });
  }

  const snapshot: ShareSnapshot = {
    version: SHARE_PROTOCOL_VERSION,
    contentType: input.contentType,
    title: input.title,
    content,
    plugins: locks,
    contentStyles,
    omitted,
    createdAt: input.now,
  };
  const snapshotBytes = Buffer.from(JSON.stringify(snapshot), "utf8");
  return {
    snapshot,
    snapshotObject: {
      sha256: sha256(snapshotBytes),
      size: snapshotBytes.length,
      mediaType: "application/json",
      bytes: snapshotBytes,
    },
    contentSha256: snapshotContentDigest(snapshot),
    resources,
    plugins: [...usage.values()],
    declarations: {
      resources: resources.map(({ sha256: digest, size, mediaType }) => ({
        sha256: digest,
        size,
        mediaType,
      })),
      plugins: pluginDeclarations,
    },
    pluginObjects,
    unsupported,
    external: { count: externalCount, hosts: [...externalHosts].sort() },
    missingTypes: [...missingTypes].sort(),
    styleBytes,
  };
}
