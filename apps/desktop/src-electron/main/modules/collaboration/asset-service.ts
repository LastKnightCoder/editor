import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createReadStream, existsSync, realpathSync, rmSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import os from "node:os";
import log from "electron-log";
import {
  resolveLibraryResourcePath,
  toLibraryResourceReference,
  type LibraryResourceContext,
} from "@tau/shared/resource-path";
import {
  ASSET_PREFIX,
  LOCAL_ASSET_PREFIX,
  isLocalAssetReference,
  isSafeResource,
  isVideoResource,
  imageMimeFromBytes,
  WHITEBOARD_FILE_LIMITS,
  type WhiteboardResourceRange,
  type DeviceIdentity,
  type SharedContent,
} from "@tau/collaboration";
import {
  collectContentResources,
  mapContentResources,
  contentResourceSlots,
  contentResourceValues,
  mapNodeResources,
  type ContentResourceDeclarations,
} from "@tau/db-schema/content-resources";
import {
  NODE_CONTRACT_PROPERTY,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import type { CollaborationLocalStore } from "./local-store";
import type { CollaborationImageFile } from "../../../../shared/collaboration-image-storage";
import { readFileSlice } from "../../services/chunked-sync";

export interface ResourceRow {
  id: string;
  document_id: string;
  name: string;
  mime: string;
  path: string;
  /** PENDING / UPLOADED / LOCAL_ONLY */
  uploaded: number;
}
const PENDING = 0;
const UPLOADED = 1;
/** 仅本机资源：不上传；path 是本机缓存文件或共享前的原始引用 */
const LOCAL_ONLY = 2;
const MAX_BYTES = 25 * 1024 * 1024;
const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/aac": ".aac",
  "audio/flac": ".flac",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-matroska": ".mkv",
  "application/pdf": ".pdf",
  "text/html": ".html",
};
const EXTENSION_MIMES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(MIME_EXTENSIONS).map(([mime, ext]) => [ext, mime])),
  ".jpeg": "image/jpeg",
};
// 视频体积大，共享时一律不上传服务器
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi", ".ogv"]);

export const isVideoFile = (file: { name: string; mime: string }) =>
  isVideoResource(file.name, file.mime);

const isUploadableFile = async (path: string) => {
  try {
    const info = await stat(path);
    return info.isFile() && info.size <= MAX_BYTES;
  } catch {
    return false;
  }
};

/** 按文档携带的资源声明改写正文与题图里的资源引用；未声明的字段原样保留 */
async function mapResources(
  value: SharedContent,
  declarations: ContentResourceDeclarations,
  transform: (reference: string) => Promise<string>
): Promise<SharedContent> {
  const mapped = new Map<string, string>();
  for (const { url } of collectContentResources(value.content, declarations))
    mapped.set(url, await transform(url));
  if (value.bannerBg) mapped.set(value.bannerBg, await transform(value.bannerBg));
  return {
    ...value,
    bannerBg: mapped.get(value.bannerBg) ?? value.bannerBg,
    content: mapContentResources(value.content, declarations, url => mapped.get(url)),
  };
}

export class CollaborationAssetService {
  private downloads = new Map<string, Promise<string>>();
  private ownerImages = new Map<string, Promise<void>>();

  constructor(
    private store: CollaborationLocalStore,
    private appDirectory: string,
    private identity: (url: string) => Promise<DeviceIdentity>,
    private resourceContext?: LibraryResourceContext
  ) {}

  private localPath(value: string): string | null {
    const local = resolveLibraryResourcePath(
      value,
      this.resourceContext ?? {
        directory: this.appDirectory,
        home: os.homedir(),
        locationId: "legacy",
      }
    );
    return isAbsolute(local) ? resolve(local) : null;
  }

  private record(resource: ResourceRow) {
    this.store.db
      .prepare("INSERT OR REPLACE INTO resources VALUES (?,?,?,?,?,?)")
      .run(
        resource.id,
        resource.document_id,
        resource.name,
        resource.mime,
        resource.path,
        resource.uploaded
      );
  }

  private assertUploadPath(path: string, documentId: string) {
    const root = realpathSync(this.appDirectory);
    const actual = realpathSync(path);
    const directories = [
      join(root, "resources"),
      join(root, "remote-resources"),
      join(root, "collaboration", "assets", encodeURIComponent(documentId)),
    ];
    if (!directories.some(directory => actual.startsWith(directory + sep)))
      throw new Error("资源不在允许的资源目录中，请通过文件上传入口添加");
  }

  private isPersistentReference(reference: string): boolean {
    const path = this.localPath(reference);
    if (!path) return /^https?:\/\//i.test(reference) && isSafeResource(reference);
    try {
      return realpathSync(path).startsWith(
        join(realpathSync(this.appDirectory), "resources") + sep
      );
    } catch {
      return false;
    }
  }

  hasPending(documentId: string) {
    return Boolean(
      this.store.db
        .prepare("SELECT 1 FROM resources WHERE document_id=? AND uploaded=? LIMIT 1")
        .get(documentId, PENDING)
    );
  }

  private get cacheDirectory() {
    return join(this.appDirectory, "collaboration", "assets");
  }

  private documentCacheDirectory(documentId: string) {
    return join(this.cacheDirectory, encodeURIComponent(documentId));
  }

  removeDocumentCache(documentId: string) {
    if (this.store.get(`resource-backup:${documentId}`, false)) return;
    rmSync(this.documentCacheDirectory(documentId), { recursive: true, force: true });
  }

  private async cache(
    documentId: string,
    file: { name: string; mime: string; bytes: Uint8Array },
    uploaded: number
  ) {
    const id = randomUUID();
    const directory = this.documentCacheDirectory(documentId);
    await mkdir(directory, { recursive: true });
    // 视频按原扩展名缓存，本机播放依赖扩展名识别格式
    const extension = extname(file.name).toLowerCase();
    const suffix =
      MIME_EXTENSIONS[file.mime] || (VIDEO_EXTENSIONS.has(extension) ? extension : ".bin");
    const path = join(directory, id + suffix);
    await writeFile(path, file.bytes, { mode: 0o600 });
    this.record({
      id,
      document_id: documentId,
      name: basename(file.name),
      mime: file.mime,
      path,
      uploaded,
    });
    return id;
  }

  async enqueue(documentId: string, file: { name: string; mime: string; bytes: Uint8Array }) {
    if (file.bytes.byteLength > MAX_BYTES) throw new Error("文件超过 25 MB");
    return ASSET_PREFIX + (await this.cache(documentId, file, PENDING));
  }

  /** 协作中插入的视频不上传：文件只缓存在本机，文档里放仅本机引用 */
  async keepLocalFile(documentId: string, file: { name: string; mime: string; bytes: Uint8Array }) {
    return LOCAL_ASSET_PREFIX + (await this.cache(documentId, file, LOCAL_ONLY));
  }

  /** 共享前的原始引用只记在本机，文档里换成不透明标识，不泄露本地路径 */
  private async keepLocalReference(documentId: string, reference: string) {
    if (reference.startsWith("data:")) {
      if (reference.length > MAX_BYTES * 1.5) throw new Error("资源超过 25 MB");
      const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(reference);
      if (!match) throw new Error("内嵌资源编码无效");
      const mime = match[1] || "text/plain";
      if (match[2] && !/^[A-Za-z0-9+/]*={0,2}$/.test(match[3])) throw new Error("内嵌资源编码无效");
      const bytes = match[2]
        ? Buffer.from(match[3], "base64")
        : Buffer.from(decodeURIComponent(match[3]));
      return this.keepLocalFile(documentId, {
        name: "embedded" + (MIME_EXTENSIONS[mime] || ".bin"),
        mime,
        bytes,
      });
    }
    const id = randomUUID();
    this.record({
      id,
      document_id: documentId,
      name: "",
      mime: "",
      path: reference,
      uploaded: LOCAL_ONLY,
    });
    return LOCAL_ASSET_PREFIX + id;
  }

  private async upload(url: string, resource: ResourceRow) {
    const filename = this.localPath(resource.path);
    if (!filename) throw new Error("待上传资源不是可读取的本机文件");
    this.assertUploadPath(filename, resource.document_id);
    const identity = await this.identity(url);
    const bytes = await readFile(filename);
    if (bytes.byteLength > MAX_BYTES) throw new Error("资源超过 25 MB");
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: resource.mime }), resource.name);
    const response = await fetch(`${url}/v1/documents/${resource.document_id}/assets`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${identity.id}:${identity.secret}`,
        "X-Asset-Id": resource.id,
      },
      body: form,
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error("资源上传失败，请检查网络和资源配额");
    const uploaded = (await response.json()) as { id: string };
    if (uploaded.id !== resource.id) throw new Error("服务器资源标识不匹配");
    this.record({ ...resource, path: filename, uploaded: UPLOADED });
  }

  /**
   * 共享时只转换本地资源，远程地址原样返回；编辑期延迟上传，首次发布等待上传完成。
   */
  async shareReference(
    url: string,
    documentId: string,
    reference: string,
    field = "",
    deferUpload = false
  ): Promise<string> {
    if (reference.startsWith("data:")) {
      const local = await this.keepLocalReference(documentId, reference);
      return this.shareReference(
        url,
        documentId,
        await this.resolveReference(url, documentId, local),
        field,
        deferUpload
      );
    }
    if (reference.startsWith(ASSET_PREFIX) || isLocalAssetReference(reference)) return reference;
    let path: string | null;
    try {
      path = this.localPath(reference);
    } catch (error) {
      // 协作端会无感知地少一份同步资源，必须留痕
      log.warn(`[AssetService] reference 路径被拒绝，退回本地引用（${reference}）: ${error}`);
      return this.keepLocalReference(documentId, reference);
    }
    if (!path)
      return isSafeResource(reference, field)
        ? reference
        : this.keepLocalReference(documentId, reference);
    const extension = extname(path).toLowerCase();
    if (VIDEO_EXTENSIONS.has(extension)) return this.keepLocalReference(documentId, reference);
    if (!(await isUploadableFile(path))) {
      if (deferUpload) throw new Error("资源无法读取或超过 25 MB");
      return this.keepLocalReference(documentId, reference);
    }
    this.assertUploadPath(path, documentId);
    const resource: ResourceRow = {
      id: randomUUID(),
      document_id: documentId,
      name: basename(path),
      mime: EXTENSION_MIMES[extension] || "application/octet-stream",
      path,
      uploaded: PENDING,
    };
    if (deferUpload) this.record(resource);
    else await this.upload(url, resource);
    return ASSET_PREFIX + resource.id;
  }

  async flush(url: string, documentId: string) {
    const resources = this.store.db
      .prepare("SELECT * FROM resources WHERE document_id=? AND uploaded=?")
      .all(documentId, PENDING) as ResourceRow[];
    for (const resource of resources) await this.upload(url, resource);
  }

  /** 存储位置由用户选择，本机文件只登记引用；协作上传失败仍保留本机资源。 */
  async prepareReference(
    url: string,
    documentId: string,
    reference: string,
    deferUpload = false
  ): Promise<string> {
    if (/^https?:\/\//i.test(reference) && isSafeResource(reference)) return reference;
    const path = this.localPath(reference);
    if (!path || !(await stat(path)).isFile()) throw new Error("资源地址无效");
    this.assertUploadPath(path, documentId);
    if (deferUpload && !(await isUploadableFile(path)))
      return this.keepLocalReference(documentId, reference);
    if (url) {
      try {
        return await this.shareReference(url, documentId, reference, "", deferUpload);
      } catch (error) {
        log.warn("[AssetService] 协作附件上传失败，保留仅本机资源", error);
      }
    }
    return this.keepLocalReference(documentId, reference);
  }

  async copyReference(
    sourceUrl: string,
    sourceDocumentId: string,
    targetUrl: string,
    targetDocumentId: string,
    reference: string
  ) {
    const path = await this.resolveReference(sourceUrl, sourceDocumentId, reference);
    const saved =
      this.ownerImageReference(sourceDocumentId, reference) ??
      (this.isPersistentReference(path) ? path : await this.persist(path));
    return this.prepareReference(targetUrl, targetDocumentId, saved);
  }

  /** 导出预算由调用方指定，与协作服务器的附件配额分开。 */
  async readTransferFile(url: string, documentId: string, reference: string, maxBytes?: number) {
    const path = await this.resolveReference(url, documentId, reference);
    const info = await stat(path);
    if (maxBytes !== undefined && info.size > maxBytes) throw new Error("资源超过导出预算");
    const row = this.store.db
      .prepare("SELECT name,mime FROM resources WHERE id=? AND document_id=?")
      .get(reference.slice(reference.indexOf(":") + 1), documentId) as
      | { name: string; mime: string }
      | undefined;
    const bytes = new Uint8Array(await readFile(path));
    return {
      name: row?.name || basename(path),
      mime:
        imageMimeFromBytes(bytes) ||
        row?.mime ||
        EXTENSION_MIMES[extname(path).toLowerCase()] ||
        "application/octet-stream",
      bytes,
    };
  }
  private async transferFileInfo(url: string, documentId: string, reference: string) {
    const path = await this.resolveReference(url, documentId, reference),
      info = await stat(path);
    if (!info.isFile() || info.size > WHITEBOARD_FILE_LIMITS.asset)
      throw new Error("资源超过 1 GiB 导出预算或不是文件");
    const row = this.store.db
      .prepare("SELECT name,mime FROM resources WHERE id=? AND document_id=?")
      .get(reference.slice(reference.indexOf(":") + 1), documentId) as
      | { name: string; mime: string }
      | undefined;
    const header = await readFileSlice(path, 0, Math.min(info.size, 32));
    return {
      path,
      name: row?.name || basename(path),
      mime:
        imageMimeFromBytes(header) ||
        row?.mime ||
        EXTENSION_MIMES[extname(path).toLowerCase()] ||
        "application/octet-stream",
      size: info.size,
      version: createHash("sha256")
        .update(JSON.stringify([path, info.size, info.ino, info.mtimeMs, info.ctimeMs]))
        .digest("hex"),
    };
  }
  async inspectTransferFile(url: string, documentId: string, reference: string) {
    const { name, mime, size, version } = await this.transferFileInfo(url, documentId, reference);
    return { name, mime, size, version };
  }
  async readTransferChunk(
    url: string,
    documentId: string,
    reference: string,
    range: WhiteboardResourceRange
  ) {
    if (
      !range ||
      !Number.isSafeInteger(range.offset) ||
      range.offset < 0 ||
      !Number.isSafeInteger(range.length) ||
      range.length < 0 ||
      range.length > WHITEBOARD_FILE_LIMITS.chunk ||
      typeof range.version !== "string"
    )
      throw new Error("资源分块范围无效");
    const file = await this.transferFileInfo(url, documentId, reference);
    if (file.version !== range.version || range.offset + range.length > file.size)
      throw new Error("导出期间资源已变化或分块越界");
    const bytes = await readFileSlice(file.path, range.offset, range.length);
    const after = await this.transferFileInfo(url, documentId, reference);
    if (after.version !== range.version || bytes.length !== range.length)
      throw new Error("导出期间资源已变化");
    return Uint8Array.from(bytes);
  }
  async resolveReference(url: string, documentId: string, reference: string) {
    if (reference.startsWith(ASSET_PREFIX))
      return this.resolve(url, documentId, reference.slice(ASSET_PREFIX.length));
    const row = isLocalAssetReference(reference) ? this.localRow(documentId, reference) : undefined;
    let path: string | null = null;
    try {
      path = row ? this.localPath(row.path) : null;
    } catch {
      path = null;
    }
    if (!path || !existsSync(path)) throw new Error("资源仅在分享者本机可用");
    return path;
  }

  private localRow(documentId: string, reference: string) {
    return this.store.db
      .prepare("SELECT * FROM resources WHERE id=? AND document_id=? AND uploaded=?")
      .get(reference.slice(LOCAL_ASSET_PREFIX.length), documentId, LOCAL_ONLY) as
      | ResourceRow
      | undefined;
  }

  resolveLocalFile(reference: string, documentId?: string): string | null {
    if (reference.startsWith(ASSET_PREFIX) || isLocalAssetReference(reference)) {
      if (!documentId) return null;
      const id = reference.slice(reference.indexOf(":") + 1);
      const row = this.store.db
        .prepare("SELECT path FROM resources WHERE id=? AND document_id=?")
        .get(id, documentId) as { path: string } | undefined;
      return row ? this.localPath(row.path) : null;
    }
    return this.localPath(reference);
  }

  resolve(url: string, documentId: string, assetId: string): Promise<string> {
    if (!/^[a-f0-9-]{36}$/.test(assetId)) return Promise.reject(new Error("资源标识不合法"));
    const key = `${url}/${documentId}/${assetId}`;
    let promise = this.downloads.get(key);
    if (!promise) {
      promise = this.download(url, documentId, assetId).finally(() => this.downloads.delete(key));
      this.downloads.set(key, promise);
    }
    return promise;
  }

  private async download(url: string, documentId: string, assetId: string) {
    const cached = this.store.db
      .prepare("SELECT * FROM resources WHERE id=? AND document_id=?")
      .get(assetId, documentId) as ResourceRow | undefined;
    const cachedPath = cached && this.localPath(cached.path);
    if (cachedPath && existsSync(cachedPath)) return cachedPath;
    const identity = await this.identity(url);
    const response = await fetch(`${url}/v1/documents/${documentId}/assets/${assetId}`, {
      headers: { Authorization: `Bearer ${identity.id}:${identity.secret}` },
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok || !response.body)
      throw new Error("资源下载失败或访问权限已撤销，请重新发起共享");
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new Error("资源超过大小限制");
      }
      parts.push(result.value);
    }
    const bytes = Buffer.concat(parts);
    const mime =
      imageMimeFromBytes(bytes) ||
      response.headers.get("content-type")?.split(";")[0] ||
      "application/octet-stream";
    const directory = this.documentCacheDirectory(documentId);
    await mkdir(directory, { recursive: true });
    const named = response.headers
      .get("content-disposition")
      ?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    let name = assetId;
    try {
      if (named) name = basename(decodeURIComponent(named));
    } catch {
      /* 无效名称不改变缓存身份。 */
    }
    const extension = extname(name).toLowerCase();
    const path = join(
      directory,
      assetId +
        (MIME_EXTENSIONS[mime] ||
          (extension === ".html" || extension === ".htm" ? ".html" : ".bin"))
    );
    await writeFile(path, bytes, { mode: 0o600 });
    this.record({
      id: assetId,
      document_id: documentId,
      name,
      mime,
      path,
      uploaded: UPLOADED,
    });
    return path;
  }

  /**
   * 把单个资源引用取回本机（会话降级逐引用调用）：资产引用下载后转存；仅本机引用还原为
   * 共享前的原始引用，本机找不到记录（其他成员插入的视频）时原样返回，由降级删除该节点；
   * 其余原样返回。
   */
  async localizeReference(url: string, documentId: string, reference: string) {
    if (isLocalAssetReference(reference)) {
      const row = this.localRow(documentId, reference);
      if (!row) return reference;
      const local = this.localPath(row.path);
      return local?.startsWith(this.cacheDirectory + sep) ? this.persist(local) : row.path;
    }
    if (!reference.startsWith(ASSET_PREFIX)) return reference;
    const saved = this.ownerImageReference(documentId, reference);
    if (saved) return saved;
    return this.persist(await this.resolve(url, documentId, reference.slice(ASSET_PREFIX.length)));
  }

  ownerImageReference(documentId: string, reference: string): string | undefined {
    const saved = this.store.get<Record<string, string>>(`owner-images:${documentId}`, {})[
      reference
    ];
    return saved && this.isPersistentReference(saved) ? saved : undefined;
  }

  async preserveOwnerImages(
    url: string,
    documentId: string,
    references: Iterable<string>,
    save: (file: CollaborationImageFile) => Promise<string>
  ): Promise<string[]> {
    const preserved: string[] = [];
    for (const reference of new Set(references)) {
      if (!reference.startsWith(ASSET_PREFIX)) continue;
      if (this.ownerImageReference(documentId, reference)) continue;
      const key = `${documentId}/${reference}`;
      let pending = this.ownerImages.get(key);
      if (!pending) {
        pending = this.preserveOwnerImage(url, documentId, reference, save).finally(() =>
          this.ownerImages.delete(key)
        );
        this.ownerImages.set(key, pending);
      }
      await pending;
      if (this.ownerImageReference(documentId, reference)) preserved.push(reference);
    }
    return preserved;
  }

  private async preserveOwnerImage(
    url: string,
    documentId: string,
    reference: string,
    save: (file: CollaborationImageFile) => Promise<string>
  ) {
    const path = await this.resolveReference(url, documentId, reference);
    const file = await this.readTransferFile(url, documentId, reference);
    if (!file.mime.startsWith("image/")) return;
    this.assertUploadPath(path, documentId);
    const saved = this.isPersistentReference(path) ? path : await save(file);
    if (!this.isPersistentReference(saved)) throw new Error("作者图片未保存到持久资源存储");
    const key = `owner-images:${documentId}`;
    this.store.set(key, { ...this.store.get<Record<string, string>>(key, {}), [reference]: saved });
  }

  /** 协作缓存文件转存到资源目录（按内容去重），会话缓存目录随结束共享清理 */
  private async persist(cached: string) {
    const directory = join(this.appDirectory, "resources", "collaboration");
    await mkdir(directory, { recursive: true });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(cached)) hash.update(chunk);
    const target = join(directory, hash.digest("hex") + extname(cached));
    if (!existsSync(target)) {
      await copyFile(cached, target);
    }
    return toLibraryResourceReference(target, this.appDirectory);
  }

  async localize(
    url: string,
    documentId: string,
    value: SharedContent,
    declarations: ContentResourceDeclarations
  ) {
    return mapResources(value, declarations, reference =>
      this.localizeReference(url, documentId, reference)
    );
  }

  async localizeDocument(
    url: string,
    documentId: string,
    value: SharedContent,
    contracts: ContentContractDictionary
  ): Promise<SharedContent> {
    return this.mapContractDocument(value, contracts, reference =>
      this.localizeReference(url, documentId, reference)
    );
  }

  async prepareLocalDocument(
    documentId: string,
    value: SharedContent,
    contracts: ContentContractDictionary
  ): Promise<SharedContent> {
    return this.mapContractDocument(value, contracts, async reference => {
      const local = isLocalAssetReference(reference);
      const row = local ? this.localRow(documentId, reference) : undefined;
      if (local && !row) return reference;
      let path: string | null;
      try {
        path = this.localPath(row?.path ?? reference);
      } catch {
        return reference;
      }
      if (!path || !existsSync(path)) return reference;
      return path.startsWith(this.cacheDirectory + sep)
        ? this.persist(path)
        : (row?.path ?? reference);
    });
  }

  async shareDocument(
    url: string,
    fromDocumentId: string,
    toDocumentId: string,
    value: SharedContent,
    contracts: ContentContractDictionary
  ): Promise<SharedContent> {
    return this.mapContractDocument(value, contracts, async (reference, field) => {
      const local =
        reference.startsWith(ASSET_PREFIX) || isLocalAssetReference(reference)
          ? await this.localizeReference(url, fromDocumentId, reference)
          : reference;
      return this.shareReference(url, toDocumentId, local, field);
    });
  }

  private async mapContractDocument(
    value: SharedContent,
    contracts: ContentContractDictionary,
    map: (reference: string, field: string) => Promise<string>
  ): Promise<SharedContent> {
    const mapped = new Map<string, Promise<string>>();
    const transform = (reference: string, field = "") => {
      const key = JSON.stringify([reference, field]);
      let result = mapped.get(key);
      if (!result) {
        result = map(reference, field);
        mapped.set(key, result);
      }
      return result;
    };
    const visit = async (
      node: SharedContent["content"][number]
    ): Promise<SharedContent["content"][number]> => {
      if (!Array.isArray(node.children)) return node;
      const id = node[NODE_CONTRACT_PROPERTY];
      const contract = typeof id === "string" ? contracts[id] : undefined;
      if (!contract || contract.domain !== "editor-node" || contract.type !== node.type)
        throw new Error("资源投影缺少匹配的节点契约");
      const replacements = new Map<string, string>();
      for (const slot of contentResourceSlots(node, contract.resources))
        for (const reference of contentResourceValues(slot))
          replacements.set(reference, await transform(reference));
      return {
        ...mapNodeResources(node, contract.resources, reference => replacements.get(reference)),
        children: await Promise.all(node.children.map(visit)),
      };
    };
    return {
      ...value,
      bannerBg: value.bannerBg ? await transform(value.bannerBg, "bannerBg") : value.bannerBg,
      content: await Promise.all(value.content.map(visit)),
    };
  }
}
