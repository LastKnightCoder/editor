import {
  SHARE_PROTOCOL_VERSION,
  SHARE_RESOURCE_SCHEME,
  type LockedPlugin,
  type ShareSnapshot,
} from "../contracts";
import type { Declared, ResolvedPlugin } from "./publish-input";
import { fail, SHA256 } from "./platform";

/** 修订记录的依赖清单：公开读取据此校验资源归属并生成插件渲染描述。 */
export interface RevisionManifest {
  resources: { sha256: string; size: number; mediaType: string }[];
  contentStyles: string[];
  plugins: ResolvedPlugin[];
}

const SCHEME_PATTERN = new RegExp(
  SHARE_RESOURCE_SCHEME.replace(/[/:.]/g, "\\$&") + "([^\"\\\\\\s)'<>]*)",
  "g"
);

/** 快照中引用的平台托管资源摘要；出现格式错误的引用即拒绝。 */
export function referencedResources(raw: string): Set<string> {
  const found = new Set<string>();
  for (const match of raw.matchAll(SCHEME_PATTERN)) {
    if (!SHA256.test(match[1])) fail(400, "INVALID_INPUT", "正文包含无效的资源引用");
    found.add(match[1]);
  }
  return found;
}

const samePlugin = (lock: LockedPlugin, plugin: ResolvedPlugin) =>
  lock.id === plugin.id &&
  lock.version === plugin.version &&
  (lock.source === "center"
    ? plugin.source === "center" && plugin.mainSha256 === lock.mainSha256
    : plugin.source === "custom" && plugin.filesSha256 === lock.filesSha256);

/**
 * 校验客户端上传的快照与本次发布声明一致，返回新修订的依赖清单与需持有的对象摘要。
 * 只持有快照实际引用的资源与锁定插件的文件，声明了但未使用的对象不计入用量。
 */
export function validateSnapshot(
  raw: string,
  expected: { contentType: string; snapshotSha256: string },
  declared: Record<string, Declared>,
  resolved: ResolvedPlugin[]
): { manifest: RevisionManifest; required: string[]; snapshot: ShareSnapshot } {
  let snapshot: ShareSnapshot;
  try {
    snapshot = JSON.parse(raw);
  } catch {
    return fail(400, "INVALID_INPUT", "正文快照不是有效的 JSON");
  }
  if (
    !snapshot ||
    snapshot.version !== SHARE_PROTOCOL_VERSION ||
    snapshot.contentType !== expected.contentType ||
    typeof snapshot.title !== "string" ||
    !Array.isArray(snapshot.content) ||
    !Array.isArray(snapshot.plugins) ||
    !Array.isArray(snapshot.contentStyles) ||
    !Array.isArray(snapshot.omitted) ||
    typeof snapshot.createdAt !== "number"
  )
    fail(400, "INVALID_INPUT", "正文快照结构无效");
  const resources = new Map<string, Declared>();
  for (const sha of referencedResources(raw)) {
    const item = declared[sha];
    if (!item || item.kind !== "image")
      fail(400, "INVALID_INPUT", "正文引用了未声明的资源", { sha256: sha });
    resources.set(sha, item);
  }
  const contentStyles: string[] = [];
  for (const style of snapshot.contentStyles) {
    const sha = style?.sha256;
    if (typeof sha !== "string" || declared[sha]?.kind !== "style")
      fail(400, "INVALID_INPUT", "正文样式未声明", { sha256: sha });
    contentStyles.push(sha);
    resources.set(sha, declared[sha]);
  }
  const plugins: ResolvedPlugin[] = [];
  for (const lock of snapshot.plugins) {
    const plugin = resolved.find(item => samePlugin(lock, item));
    if (!plugin)
      fail(422, "PLUGIN_NOT_DISTRIBUTABLE", "快照锁定的插件无法按发行核验", {
        id: lock?.id,
        version: lock?.version,
      });
    if (plugins.some(item => item.id === plugin.id))
      fail(400, "INVALID_INPUT", "快照锁定的插件重复");
    plugins.push(plugin);
  }
  const required = new Set([expected.snapshotSha256, ...resources.keys()]);
  for (const plugin of plugins)
    if (plugin.source === "custom") for (const file of plugin.files) required.add(file.sha256);
  return {
    snapshot,
    required: [...required],
    manifest: {
      resources: [...resources.values()].map(({ sha256, size, mediaType }) => ({
        sha256,
        size,
        mediaType,
      })),
      contentStyles,
      plugins,
    },
  };
}

/** 读取时把资源占位地址换成带分享上下文的受控入口。 */
export function rewriteResources(raw: string, shareId: string) {
  return raw.replace(
    SCHEME_PATTERN,
    (_, sha: string) => `/api/v1/public/shares/${shareId}/r/${sha}`
  );
}
