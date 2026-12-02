import AdmZip from "adm-zip";
import { inflateRawSync } from "node:zlib";
import { sha256Hex, type Env } from "./platform";
import { relativePath } from "./publish-input";

type CenterManifest = Record<string, unknown> & {
  main: string;
  styles?: string;
  integrity: Record<string, string>;
  backend?: { entry?: unknown };
  agent?: { modules?: unknown; assets?: unknown };
};

/** 中心插件派生产物：从已核验的发行包取出浏览器入口、样式与其余运行时文件。 */
export interface CenterArtifact {
  pluginId: string;
  version: string;
  mainSha256: string;
  manifest: CenterManifest;
  /** 阅读页可取的全部文件；公开读取只分发此清单内的路径。 */
  files: { path: string; sha256: string; size: number; mediaType: string }[];
}

export type CenterResolution =
  | { ok: true; artifact: CenterArtifact }
  | { ok: false; reason: string };

const VISIBLE_RELEASE = `SELECT r.sha256, r.object_key FROM releases r
  WHERE r.plugin_id=? AND r.version=? AND r.state='published' AND r.revoked_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM plugins dp WHERE dp.id=r.plugin_id AND dp.disabled_at IS NOT NULL)`;
const EXPANDED_LIMIT = 32 * 1024 * 1024;
const RUNTIME_FILE_LIMIT = 200;

/** 按扩展名判定的浏览器运行时类型（与自定义插件允许的类型一致）；其他扩展名不分发。 */
const RUNTIME_MEDIA_TYPES: Record<string, string> = {
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  wasm: "application/wasm",
  json: "application/json",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};
const runtimeMediaType = (path: string) =>
  RUNTIME_MEDIA_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];

export const centerKey = (pluginId: string, version: string, mainSha256: string, path: string) =>
  `plugins/center/${pluginId}/${version}/${mainSha256}/${path}`;

function unpack(entry: AdmZip.IZipEntry): Buffer {
  const packed = entry.getCompressedData();
  const bytes =
    entry.header.method === 0
      ? packed
      : entry.header.method === 8
        ? inflateRawSync(packed, { maxOutputLength: EXPANDED_LIMIT })
        : null;
  if (!bytes || bytes.length !== entry.header.size) throw new Error("ZIP 条目无效");
  return bytes;
}

/** 公开读取的路径规范化：拒绝空段、`.`、`..`、反斜杠与控制字符，返回 null 表示越界。 */
export function normalizePluginPath(parts: string[]): string | null {
  const path = parts.join("/");
  const hasControl = [...path].some(char => char.charCodeAt(0) < 0x20);
  return relativePath(path) && !hasControl ? path : null;
}

/** 非浏览器运行时的声明文件：后台入口、Agent 模块与资源、技能目录。 */
function nonRuntimeFiles(manifest: CenterManifest): Set<string> {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  return new Set([
    ...(typeof manifest.backend?.entry === "string" ? [manifest.backend.entry] : []),
    ...list(manifest.agent?.modules),
    ...list(manifest.agent?.assets),
  ]);
}

/** 入口、样式之外，manifest integrity 中声明的浏览器运行时文件（字体、WASM 等）。 */
function runtimeFiles(manifest: CenterManifest): [string, string][] {
  const excluded = nonRuntimeFiles(manifest);
  const entries: [string, string][] = [];
  for (const path of Object.keys(manifest.integrity).sort()) {
    if (
      path === manifest.main ||
      path === manifest.styles ||
      excluded.has(path) ||
      path.startsWith("skills/")
    )
      continue;
    const mediaType = runtimeMediaType(path);
    if (!mediaType) continue;
    if (!relativePath(path)) throw new Error("运行时文件路径无效");
    entries.push([path, mediaType]);
  }
  if (entries.length > RUNTIME_FILE_LIMIT) throw new Error("运行时文件过多");
  return entries;
}

export async function centerReleaseVisible(env: Env, pluginId: string, version: string) {
  return Boolean(await env.CENTER_DB.prepare(VISIBLE_RELEASE).bind(pluginId, version).first());
}

async function cached(
  env: Env,
  pluginId: string,
  version: string,
  mainSha256: string
): Promise<CenterArtifact | null> {
  const row = await env.DB.prepare(
    "SELECT manifest_json, files_json FROM center_artifacts WHERE plugin_id=? AND version=? AND main_sha256=?"
  )
    .bind(pluginId, version, mainSha256)
    .first<{ manifest_json: string; files_json: string }>();
  return row
    ? ({
        pluginId,
        version,
        mainSha256,
        manifest: JSON.parse(row.manifest_json),
        files: JSON.parse(row.files_json),
      } satisfies CenterArtifact)
    : null;
}

/** 已派生的中心插件文件；不在派生清单内的路径（含后台、未分发类型）返回 null。 */
export async function centerFile(
  env: Env,
  pluginId: string,
  version: string,
  mainSha256: string,
  path: string
) {
  const artifact = await cached(env, pluginId, version, mainSha256);
  return artifact?.files.find(file => file.path === path) ?? null;
}

/**
 * 按中心可信发行记录核验客户端声明的中心插件；不能凭自报 ID 授予中心身份。
 * 派生产物写入确定的键，重复处理同一发行得到相同结果。
 */
export async function resolveCenterPlugin(
  env: Env,
  declaration: { id: string; version: string; mainSha256: string; stylesSha256?: string }
): Promise<CenterResolution> {
  const { id, version, mainSha256 } = declaration;
  const matchStyles = (artifact: CenterArtifact): CenterResolution => {
    const styles = artifact.manifest.styles;
    const actual = styles ? artifact.manifest.integrity[styles] : undefined;
    if ((declaration.stylesSha256 ?? undefined) !== actual)
      return { ok: false, reason: "样式与中心发行不一致" };
    return { ok: true, artifact };
  };
  let release: { sha256: string; object_key: string } | null;
  try {
    release = await env.CENTER_DB.prepare(VISIBLE_RELEASE)
      .bind(id, version)
      .first<{ sha256: string; object_key: string }>();
  } catch {
    return { ok: false, reason: "插件中心暂不可用" };
  }
  if (!release) return { ok: false, reason: "中心没有可分发的该版本" };
  const hit = await cached(env, id, version, mainSha256);
  if (hit) return matchStyles(hit);
  if (release.object_key !== `${id}/${version}/${release.sha256}.zip`)
    return { ok: false, reason: "中心发行记录不完整" };
  const object = await env.CENTER_RELEASES.get(release.object_key);
  if (!object) return { ok: false, reason: "中心发行包暂不可读" };
  const zipBytes = new Uint8Array(await object.arrayBuffer());
  if (sha256Hex(zipBytes) !== release.sha256) return { ok: false, reason: "中心发行包摘要不一致" };
  let manifest: CenterManifest;
  const files: CenterArtifact["files"] = [];
  const contents = new Map<string, Buffer>();
  try {
    const zip = new AdmZip(Buffer.from(zipBytes));
    const manifestEntry = zip.getEntry(`${id}/manifest.json`);
    if (!manifestEntry) throw new Error();
    manifest = JSON.parse(unpack(manifestEntry).toString("utf8"));
    if (
      manifest?.id !== id ||
      manifest.version !== version ||
      !relativePath(manifest.main) ||
      !manifest.main.endsWith(".js") ||
      (manifest.styles !== undefined &&
        (!relativePath(manifest.styles) || !manifest.styles.endsWith(".css"))) ||
      !manifest.integrity ||
      typeof manifest.integrity !== "object"
    )
      throw new Error();
    let expanded = 0;
    for (const [path, mediaType] of [
      [manifest.main, "text/javascript"],
      ...(manifest.styles ? [[manifest.styles, "text/css"]] : []),
      ...runtimeFiles(manifest),
    ] as [string, string][]) {
      const entry = zip.getEntry(`${id}/${path}`);
      if (!entry || entry.isDirectory) throw new Error();
      const bytes = unpack(entry);
      expanded += bytes.length;
      if (expanded > EXPANDED_LIMIT) throw new Error();
      const digest = sha256Hex(bytes);
      if (digest !== manifest.integrity[path]) throw new Error();
      files.push({ path, sha256: digest, size: bytes.length, mediaType });
      contents.set(path, bytes);
    }
  } catch {
    return { ok: false, reason: "中心发行包缺少可用的浏览器产物" };
  }
  if (manifest.integrity[manifest.main] !== mainSha256)
    return { ok: false, reason: "本机插件与中心发行字节不一致" };
  for (const file of files)
    await env.OBJECTS.put(centerKey(id, version, mainSha256, file.path), contents.get(file.path)!, {
      httpMetadata: { contentType: file.mediaType },
      sha256: file.sha256,
    });
  await env.DB.prepare(
    "INSERT OR IGNORE INTO center_artifacts(plugin_id,version,main_sha256,release_sha256,manifest_json,files_json,created_at) VALUES(?,?,?,?,?,?,?)"
  )
    .bind(
      id,
      version,
      mainSha256,
      release.sha256,
      JSON.stringify(manifest),
      JSON.stringify(files),
      Date.now()
    )
    .run();
  return matchStyles((await cached(env, id, version, mainSha256))!);
}
