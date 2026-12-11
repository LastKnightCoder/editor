import { ipcMain } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, pathExists } from "fs-extra/esm";

import BackendWebSocketServer from "../utils/BackendWebSocketServer";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { libraryExecution, libraryRegistry } from "../services/library-storage/host";
import { libraryRequestHandler } from "../services/library-storage/request";
import { collectLibraryResourceReferences } from "../services/library-storage/resource-references";
import { resourceContextForLocation } from "../services/library-storage/resource-context";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import log from "electron-log";
import {
  IRateLimitConfig,
  RATE_LIMIT_CONFIGS,
  IResourceSyncProgress,
  IFileSyncStatus,
  ISyncStatusFile,
  ResourceSyncStatus,
  ResourceSyncOptions,
  ResourceSyncProvider,
  ResourceSyncSnapshot,
  LocalSkipDownloadItem,
  LocalLargeScanResult,
  MissingResourceInfo,
  ResourceSyncPlan,
  ResourceSyncIssue,
} from "@/types/resource-sync";
import {
  classifyResourceCandidates,
  isLargeResourceFile,
  normalizeLargeFileThresholdMB,
} from "@tau/shared/sync-large-files";
import { IRemoteFileInfo } from "@/types/sync";
import databaseModule from "./database";
import { pluginSyncSessions } from "../services/plugin-sync";
import { copyJson } from "@tau/plugins/host";
import { uploadChunkedPath, downloadChunkedPath, chunkDigest } from "../services/chunked-sync";
import {
  RESOURCE_OBJECT_PREFIX,
  resourceManifestObject,
  decodeChunkManifest,
  assertFileName,
} from "@tau/db-schema/sync-protocol";
import { pluginSyncStatusFile } from "../services/plugin-sync-status";

interface SyncTask {
  name: string;
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  size: number;
}

interface StatusFileMeta {
  path: string;
  file: ISyncStatusFile;
}

const RESOURCE_PREFIX = "resources";
const STATUS_DIR_NAME = "sync-status";
const LOCAL_SKIP_DOWNLOADS_FILE = "local-skip-downloads.json";
const MANIFEST_PROBE_CONCURRENCY = 3;

interface CachedRemoteManifest {
  name: string;
  size: number;
}

interface ListRemoteContext {
  localSizes: ReadonlyMap<string, number>;
  syncedLocal: ReadonlySet<string>;
  manifestCache: Map<string, CachedRemoteManifest>;
  onCacheDirty: () => void;
  isCancelled: () => boolean;
  onError: (name: string, error: unknown) => void;
}

function diagnosticText(value: string): string {
  // 保留原始路径段，URL 规范化会抹掉触发校验失败的 `..`。
  const text = value.replace(
    /https?:\/\/[^\s"'<>]+/gi,
    address => address.replace(/^(https?:\/\/)[^/?#]*@/i, "$1").split(/[?#]/, 1)[0]
  );
  return text.length > 2048 ? `${text.slice(0, 2048)}…` : text;
}

const sleep = (ms: number) =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

class RateLimitedExecutor {
  private config: IRateLimitConfig;
  private runningCount = 0;
  private lastRequestTime = 0;

  constructor(config: IRateLimitConfig) {
    this.config = config;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    await this.waitForSlot();
    try {
      await this.waitForRateLimit();
      return await this.executeWithRetry(fn);
    } finally {
      this.runningCount--;
    }
  }

  private async waitForSlot() {
    while (this.runningCount >= this.config.maxConcurrent) {
      await sleep(50);
    }
    this.runningCount++;
  }

  private async waitForRateLimit() {
    if (!this.config.requestsPerSecond || this.config.requestsPerSecond <= 0) {
      return;
    }
    const interval = 1000 / this.config.requestsPerSecond;
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < interval) {
      await sleep(interval - elapsed);
    }
    this.lastRequestTime = Date.now();
  }

  private async executeWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: Error | null = null;
    for (let i = 0; i <= this.config.retryCount; i++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error as Error;
        if (lastError.name === "AbortError") throw error;
        if (i < this.config.retryCount) {
          const delay = this.config.retryDelayMs * Math.pow(this.config.retryBackoffMultiplier, i);
          await sleep(delay);
        }
      }
    }
    throw lastError || new Error("未知错误");
  }
}

interface ProviderAdapter {
  dispose?(): Promise<void>;
  list(
    prefix: string,
    required: ReadonlySet<string>,
    context: ListRemoteContext
  ): Promise<IRemoteFileInfo[]>;
  uploadPath(objectName: string, localPath: string, check: () => void): Promise<void>;
  downloadPath(objectName: string, localPath: string, check: () => void): Promise<void>;
}

class PluginResourceAdapter implements ProviderAdapter {
  constructor(
    private readonly session: string,
    private readonly owner: number,
    private readonly onAbort: () => void
  ) {}
  private async call(method: Parameters<typeof pluginSyncSessions.call>[2], args: unknown[]) {
    try {
      return await pluginSyncSessions.call(this.owner, this.session, method, args);
    } catch (error) {
      if ((error as Error).name === "AbortError") this.onAbort();
      throw error;
    }
  }
  private store = {
    fileExists: async (name: string) => Boolean(await this.call("fileExists", [name])),
    uploadFile: async (name: string, bytes: Uint8Array) =>
      Boolean(await this.call("uploadFile", [name, bytes])),
    downloadFile: async (name: string) => this.call("downloadFile", [name]) as Promise<Uint8Array>,
  };
  async list(prefix: string, required: ReadonlySet<string>, context: ListRemoteContext) {
    const files: IRemoteFileInfo[] = [];
    const seenNames = new Set<string>();
    const pending: Array<{ name: string; object: string; isLocal: boolean }> = [];

    for (const name of required) {
      assertFileName(name);
      const object = await resourceManifestObject(name, chunkDigest);
      if (!object.startsWith(prefix)) throw new Error("资源对象身份无效");

      const localSize = context.localSizes.get(name);
      if (localSize !== undefined && context.syncedLocal.has(name)) {
        // 本机已有且账本已确认同步的文件不再重复探测云端
        seenNames.add(name);
        files.push({ name, path: object, size: localSize });
        continue;
      }

      const cached = context.manifestCache.get(object);
      if (
        cached &&
        cached.name === name &&
        object === (await resourceManifestObject(cached.name, chunkDigest))
      ) {
        seenNames.add(cached.name);
        files.push({ name: cached.name, path: object, size: cached.size });
        continue;
      }

      pending.push({ name, object, isLocal: localSize !== undefined });
    }

    if (pending.length === 0) return files;

    let cursor = 0;
    let firstError: unknown = null;
    const worker = async () => {
      while (firstError === null && !context.isCancelled()) {
        const index = cursor++;
        if (index >= pending.length) return;
        const item = pending[index];
        try {
          if (!(await this.store.fileExists(item.object))) continue;
          if (item.isLocal) {
            // 本机已有文件只需确认云端存在，无需额外下载清单正文
            if (seenNames.has(item.name)) throw new Error("资源清单身份冲突");
            seenNames.add(item.name);
            files.push({
              name: item.name,
              path: item.object,
              size: context.localSizes.get(item.name) ?? 0,
            });
            continue;
          }
          if (!item.object.startsWith(RESOURCE_OBJECT_PREFIX) || !item.object.endsWith(".json"))
            throw new Error("资源清单路径无效");
          const manifest = await decodeChunkManifest(
            await this.store.downloadFile(item.object),
            chunkDigest
          );
          assertFileName(manifest.name);
          if (
            item.object !== (await resourceManifestObject(manifest.name, chunkDigest)) ||
            seenNames.has(manifest.name)
          )
            throw new Error("资源清单身份冲突");
          seenNames.add(manifest.name);
          context.manifestCache.set(item.object, { name: manifest.name, size: manifest.size });
          context.onCacheDirty();
          files.push({ name: manifest.name, path: item.object, size: manifest.size });
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            if (firstError === null) firstError = error;
            return;
          }
          context.onError(item.name, error);
        }
      }
    };

    const workerCount = Math.min(MANIFEST_PROBE_CONCURRENCY, pending.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (firstError !== null) throw firstError;
    return files;
  }
  async uploadPath(name: string, localPath: string, check: () => void) {
    await uploadChunkedPath(this.store, name, localPath, check);
  }
  async downloadPath(name: string, localPath: string, check: () => void) {
    await downloadChunkedPath(this.store, name, localPath, check, path.basename(localPath));
  }
  dispose() {
    return pluginSyncSessions.end(this.owner, this.session);
  }
}

class ResourceSyncModule {
  private backendServer: BackendWebSocketServer | null = null;
  private adapter: ProviderAdapter | null = null;
  private statuses: Record<string, IFileSyncStatus> = {};
  private statusMeta: StatusFileMeta | null = null;
  private currentStatusName: string | null = null;
  private planReady = false;
  private running = false;
  private cancelRequested = false;
  private progress: IResourceSyncProgress = this.createEmptyProgress();
  private lastOptions: ResourceSyncOptions | null = null;
  private executor: RateLimitedExecutor | null = null;

  private readonly libraries = new Map<string, ResourceSyncModule>();
  constructor(private readonly location?: LibraryLocation) {}

  private current(): ResourceSyncModule {
    const location = libraryExecution.paths().location;
    let sync = this.libraries.get(location.locationId);
    if (!sync) {
      sync = new ResourceSyncModule(location);
      this.libraries.set(location.locationId, sync);
    }
    sync.backendServer = this.backendServer;
    return sync;
  }
  private owner(): LibraryLocation {
    if (!this.location) throw new Error("资源同步缺少所属资料库");
    return libraryRegistry.location(this.location.name, this.location.locationId);
  }
  assertIdle(roots: readonly string[]): void {
    if (
      [...this.libraries.values()].some(
        sync => sync.location && roots.includes(sync.location.root) && sync.running
      )
    )
      throw new Error("资料库仍有资源正在同步，请停止后再迁移");
  }

  async init(backendServer: BackendWebSocketServer) {
    this.backendServer = backendServer;
    this.registerIpcHandlers();
  }

  private createEmptyProgress(): IResourceSyncProgress {
    return {
      totalFiles: 0,
      processedFiles: 0,
      currentFile: null,
      status: "idle",
      uploadCount: 0,
      downloadCount: 0,
      skippedCount: 0,
      errorCount: 0,
      startTime: null,
    };
  }

  private registerIpcHandlers() {
    type Handler = Parameters<typeof ipcMain.handle>[1];
    const handle = (
      channel: string,
      handler: (sync: ResourceSyncModule, ...args: Parameters<Handler>) => ReturnType<Handler>
    ) =>
      ipcMain.handle(
        channel,
        libraryRequestHandler((event, ...args) => handler(this.current(), event, ...args))
      );
    handle("resource-sync:start", async (sync, event, options) => {
      return await sync.startSync(options as ResourceSyncOptions, event.sender.id);
    });

    handle("resource-sync:resume", async (sync, event, options) => {
      const payload = (options as ResourceSyncOptions) || sync.lastOptions;
      if (!payload) return { ok: false, message: "缺少同步配置" };
      return await sync.startSync(payload, event.sender.id);
    });

    handle("resource-sync:retry-failed", async (sync, event, options, fileName?: string) => {
      const payload = (options as ResourceSyncOptions) || sync.lastOptions;
      if (!payload) return { ok: false, message: "缺少同步配置" };
      return await sync.startSync(payload, event.sender.id, { retryFailedOnly: true, fileName });
    });

    handle("resource-sync:cancel", async sync => {
      sync.cancelRequested = true;
      return { ok: true };
    });

    handle(
      "resource-sync:get-snapshot",
      async (sync, _event, options: ResourceSyncOptions): Promise<ResourceSyncSnapshot> => {
        const fileName = sync.getStatusFileName(options).fileName;
        if (fileName === sync.currentStatusName) {
          return {
            progress: sync.progress,
            statusFile:
              sync.planReady && sync.statusMeta
                ? { ...sync.statusMeta.file, files: sync.statuses }
                : null,
          };
        }
        const { file } = await sync.prepareStatusFile(options);
        return { progress: sync.createEmptyProgress(), statusFile: file };
      }
    );

    handle("resource-sync:list-local-files", async sync => {
      const directory = path.join(sync.owner().root, RESOURCE_PREFIX);
      await ensureDir(directory);
      return sync.scanLocalFiles(directory);
    });

    handle("resource-sync:refresh", async (sync, event, options) => {
      try {
        const payload = (options as ResourceSyncOptions) || sync.lastOptions;
        if (!payload) {
          throw new Error("缺少同步配置");
        }
        if (sync.running) {
          throw new Error("资源同步正在进行中，无法刷新");
        }
        const status = await sync.refreshStatus(payload, event.sender.id);
        return status;
      } catch (error) {
        log.error("[resource-sync] refresh failed", error);
        throw error;
      }
    });

    handle("resource-sync:scan-local-large", async (sync, _event, options: ResourceSyncOptions) => {
      return await sync.scanLocalLarge(options);
    });

    handle("resource-sync:plan", async (sync, event, options: ResourceSyncOptions) => {
      const payload = options || sync.lastOptions;
      if (!payload) throw new Error("缺少同步配置");
      if (sync.running) throw new Error("资源同步正在进行中，无法规划");
      return await sync.planStatus(payload, event.sender.id);
    });

    handle(
      "resource-sync:download-file",
      async (sync, event, options: ResourceSyncOptions, fileName: string) => {
        const payload = options || sync.lastOptions;
        if (!payload) return { ok: false, message: "缺少同步配置" };
        return await sync.downloadSingleFile(payload, event.sender.id, fileName);
      }
    );

    handle("resource-sync:skip-downloads-list", async sync => {
      return await sync.readLocalSkipDownloads();
    });

    handle(
      "resource-sync:skip-downloads-add",
      async (sync, _event, items: Array<{ fileName: string; fileSize?: number | null }>) => {
        return await sync.addLocalSkipDownloads(items);
      }
    );

    handle("resource-sync:skip-downloads-remove", async (sync, _event, fileNames: string[]) => {
      return await sync.removeLocalSkipDownloads(fileNames);
    });

    handle(
      "resource-sync:inspect-file",
      async (sync, _event, options: ResourceSyncOptions | null, fileName: string) => {
        return await sync.inspectResourceFile(options, fileName);
      }
    );
  }

  private getRateLimitConfig(provider: ResourceSyncProvider, override?: Partial<IRateLimitConfig>) {
    const base = RATE_LIMIT_CONFIGS[provider] || RATE_LIMIT_CONFIGS.plugin;
    const merged = {
      ...base,
      ...override,
    };
    merged.maxConcurrent = Math.min(merged.maxConcurrent, 3);
    return merged;
  }

  private async createAdapter(options: ResourceSyncOptions, owner: number) {
    switch (options.provider) {
      case "plugin":
        return new PluginResourceAdapter(
          await pluginSyncSessions.begin(owner, options.pluginId, copyJson(options.config)),
          owner,
          () => {
            this.cancelRequested = true;
          }
        );
      default:
        throw new Error("不支持的同步提供者");
    }
  }

  private async startSync(
    options: ResourceSyncOptions,
    owner: number,
    flags?: { retryFailedOnly?: boolean; fileName?: string }
  ) {
    if (this.running) {
      return { ok: false, message: "资源同步正在进行中" };
    }
    this.running = true;
    this.cancelRequested = false;
    this.progress = this.createEmptyProgress();
    this.progress.status = "scanning";
    this.progress.startTime = Date.now();
    this.lastOptions = options;
    this.currentStatusName = this.getStatusFileName(options).fileName;
    this.planReady = false;
    this.notifyProgress();

    try {
      log.info("[resource-sync] start", {
        provider: options.provider,
      });
      this.adapter = await this.createAdapter(options, owner);
      const statusMeta = await this.prepareStatusFile(options);
      this.statusMeta = statusMeta;
      this.statuses = { ...statusMeta.file.files };

      const blacklist = this.getResourceBlacklist();
      const localSkipDownloads = new Set(
        (await this.readLocalSkipDownloads()).map(item => item.fileName)
      );
      const approvedLargeFiles = new Set(options.approvedLargeFiles ?? []);
      let retryTargets: Set<string> | null = null;
      if (flags?.retryFailedOnly) {
        retryTargets = this.markErrorsPending(flags.fileName);
        if (flags.fileName) {
          approvedLargeFiles.add(flags.fileName);
        }
        if (blacklist.size && retryTargets?.size) {
          blacklist.forEach(name => retryTargets?.delete(name));
        }
      } else {
        this.markErrorsPending();
      }

      const plan = await this.buildPlan(this.adapter, retryTargets, blacklist, localSkipDownloads, {
        thresholdMB: normalizeLargeFileThresholdMB(options.largeFileThresholdMB),
        approvedLargeFiles,
      });
      if (this.cancelRequested) {
        this.progress.status = "cancelled";
        this.notifyProgress();
        return { ok: false, cancelled: true, message: "同步已取消" };
      }
      log.info("[resource-sync] plan built", {
        total: plan.tasks.length,
        uploads: plan.tasks.filter(t => t.direction === "upload").length,
        downloads: plan.tasks.filter(t => t.direction === "download").length,
        largeSkipped: plan.summary.largePending.length,
      });
      this.planReady = true;
      if (plan.tasks.length) {
        this.progress.status = "syncing";
        this.notifyProgress();
        await this.saveStatusFile();
        this.executor = new RateLimitedExecutor(
          this.getRateLimitConfig(options.provider, options.rateLimit)
        );
        await this.executeTasks(plan.tasks);
      }

      if (this.cancelRequested) {
        this.progress.status = "cancelled";
      } else if (this.progress.errorCount > 0) {
        this.progress.status = "error";
        this.progress.message = "部分资源同步失败";
      } else {
        this.progress.status = "completed";
        const largePendingSet = new Set(plan.summary.largePending.map(item => item.name));
        const hasRemainingNormal = Object.entries(this.statuses).some(
          ([name, file]) =>
            !largePendingSet.has(name) && file.syncStatus !== ResourceSyncStatus.Synced
        );
        if (!hasRemainingNormal) {
          statusMeta.file.lastSyncTime = Date.now();
        }
      }
      await this.saveStatusFile();
      this.notifyProgress();
      log.info("[resource-sync] finished", {
        databaseName: this.location?.name,
        locationId: this.location?.locationId,
        status: this.progress.status,
        total: this.progress.totalFiles,
        processed: this.progress.processedFiles,
        failed: this.progress.errorCount,
        elapsedMs: Date.now() - (this.progress.startTime ?? Date.now()),
      });
      if (this.progress.status === "error") {
        return {
          ok: false,
          message: this.progress.message,
          failedCount: this.progress.errorCount,
        };
      }
      if (this.progress.status === "cancelled")
        return { ok: false, cancelled: true, message: "同步已取消" };
      return { ok: true };
    } catch (error) {
      log.error("[resource-sync] failed", error);
      this.progress.status = "error";
      const message = (error as Error).message || "资源同步失败";
      this.progress.message = message;
      this.notifyProgress();
      return { ok: false, message };
    } finally {
      try {
        await this.adapter?.dispose?.();
      } finally {
        this.adapter = null;
        this.running = false;
        this.progress.currentFile = null;
      }
    }
  }

  private async refreshStatus(options: ResourceSyncOptions, owner: number) {
    const { statusFile } = await this.compareWithRemote(options, owner);
    return statusFile;
  }

  private async planStatus(options: ResourceSyncOptions, owner: number): Promise<ResourceSyncPlan> {
    const { summary } = await this.compareWithRemote(options, owner);
    return summary;
  }

  private async compareWithRemote(options: ResourceSyncOptions, owner: number) {
    if (this.running) throw new Error("资源同步或刷新正在进行中");
    this.running = true;
    this.currentStatusName = this.getStatusFileName(options).fileName;
    this.planReady = false;
    this.progress = this.createEmptyProgress();
    this.progress.status = "checking";
    this.notifyProgress();
    let adapter: ProviderAdapter | null = null;
    try {
      adapter = await this.createAdapter(options, owner);
      const statusMeta = await this.prepareStatusFile(options);
      this.statusMeta = statusMeta;
      this.statuses = { ...statusMeta.file.files };
      const blacklist = this.getResourceBlacklist();
      const localSkipDownloads = new Set(
        (await this.readLocalSkipDownloads()).map(item => item.fileName)
      );
      const plan = await this.buildPlan(adapter, null, blacklist, localSkipDownloads, {
        thresholdMB: normalizeLargeFileThresholdMB(options.largeFileThresholdMB),
        approvedLargeFiles: new Set(options.approvedLargeFiles ?? []),
      });

      this.planReady = true;
      this.progress.status = this.progress.errorCount > 0 ? "error" : "idle";
      if (this.progress.errorCount > 0) this.progress.message = "部分资源同步失败";
      this.progress.currentFile = null;
      this.progress.startTime = null;

      await this.saveStatusFile();
      this.notifyProgress();
      log.info("[resource-sync] refresh completed", {
        total: plan.tasks.length,
        upload: plan.tasks.filter(t => t.direction === "upload").length,
        download: plan.tasks.filter(t => t.direction === "download").length,
        largePending: plan.summary.largePending.length,
        adapterReady: !!adapter,
      });
      return { statusFile: this.statusMeta?.file || null, summary: plan.summary };
    } catch (error) {
      this.progress.status = "error";
      this.progress.message = error instanceof Error ? error.message : "资源文件比对失败";
      this.notifyProgress();
      throw error;
    } finally {
      try {
        await adapter?.dispose?.();
      } finally {
        this.running = false;
      }
    }
  }

  /** 上传前快速本地扫盘：无需网络即可检出尚未同步且超过阈值的大文件。 */
  private async scanLocalLarge(options: ResourceSyncOptions): Promise<LocalLargeScanResult> {
    const thresholdMB = normalizeLargeFileThresholdMB(options.largeFileThresholdMB);
    const resourcesDir = path.join(this.owner().root, RESOURCE_PREFIX);
    await ensureDir(resourcesDir);
    const [statusMeta, localFiles] = await Promise.all([
      this.prepareStatusFile(options),
      this.scanLocalFiles(resourcesDir),
    ]);
    const blacklist = this.getResourceBlacklist();
    const largePending: LocalLargeScanResult["largePending"] = [];
    const localNames = new Set(localFiles.map(file => file.name));
    const skippedDownloads = new Set(
      (await this.readLocalSkipDownloads()).map(item => item.fileName)
    );
    let normalUploadCount = 0;
    let normalTotalBytes = 0;

    for (const local of localFiles) {
      if (blacklist.has(local.name)) continue;
      const recorded = statusMeta.file.files[local.name];
      if (recorded?.syncStatus === ResourceSyncStatus.Synced) continue;
      if (isLargeResourceFile(local.size, thresholdMB)) {
        largePending.push({ name: local.name, direction: "upload", size: local.size });
      } else {
        normalUploadCount++;
        normalTotalBytes += local.size;
      }
    }

    for (const [name, recorded] of Object.entries(statusMeta.file.files)) {
      if (
        recorded.syncDirection === "download" &&
        recorded.syncStatus === ResourceSyncStatus.Pending &&
        !localNames.has(name) &&
        !blacklist.has(name) &&
        !skippedDownloads.has(name) &&
        isLargeResourceFile(recorded.fileSize, thresholdMB)
      ) {
        largePending.push({ name, direction: "download", size: recorded.fileSize ?? 0 });
      }
    }
    largePending.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
    return { thresholdMB, normalUploadCount, normalTotalBytes, largePending };
  }

  /** 按需单独下载单个远端资源（绕过大文件阈值与本机跳过下载名单，成功后自动移出跳过名单）。 */
  private async downloadSingleFile(options: ResourceSyncOptions, owner: number, fileName: string) {
    if (this.running) return { ok: false, message: "资源同步正在进行中" };
    assertFileName(fileName);
    this.running = true;
    this.cancelRequested = false;
    let adapter: ProviderAdapter | null = null;
    try {
      adapter = await this.createAdapter(options, owner);
      const statusMeta = await this.prepareStatusFile(options);
      this.statusMeta = statusMeta;
      this.statuses = { ...statusMeta.file.files };
      const resourcesDir = path.join(this.owner().root, RESOURCE_PREFIX);
      await ensureDir(resourcesDir);
      const remoteObject = await resourceManifestObject(fileName, chunkDigest);
      const localPath = path.join(resourcesDir, fileName);
      await adapter.downloadPath(remoteObject, localPath, () => {
        this.owner();
        if (this.cancelRequested) throw new DOMException("资源同步已取消", "AbortError");
      });
      const stat = await fs.stat(localPath);
      this.statuses[fileName] = {
        syncStatus: ResourceSyncStatus.Synced,
        syncDirection: "download",
        fileSize: stat.size,
        lastSyncTime: Date.now(),
        errorMessage: null,
        retryCount: 0,
      };
      await this.removeLocalSkipDownloads([fileName]);
      await this.saveStatusFile();
      this.notifyProgress();
      return { ok: true };
    } catch (error) {
      log.error("[resource-sync] downloadSingleFile failed", { fileName, error });
      return { ok: false, message: error instanceof Error ? error.message : "下载失败" };
    } finally {
      try {
        await adapter?.dispose?.();
      } finally {
        this.running = false;
      }
    }
  }

  private localSkipDownloadsPath(): string {
    const location = this.owner();
    return path.join(location.root, STATUS_DIR_NAME, location.id, LOCAL_SKIP_DOWNLOADS_FILE);
  }

  private async readLocalSkipDownloads(): Promise<LocalSkipDownloadItem[]> {
    const filePath = this.localSkipDownloadsPath();
    if (!(await pathExists(filePath))) return [];
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, "utf-8"));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is LocalSkipDownloadItem =>
          Boolean(item) && typeof item.fileName === "string" && item.fileName.trim().length > 0
      );
    } catch (error) {
      log.warn("[resource-sync] failed to read local-skip-downloads.json", error);
      return [];
    }
  }

  private async writeLocalSkipDownloads(items: LocalSkipDownloadItem[]) {
    const filePath = this.localSkipDownloadsPath();
    await ensureDir(path.dirname(filePath));
    await fs.writeFile(filePath, JSON.stringify(items, null, 2), "utf-8");
  }

  private async addLocalSkipDownloads(
    incoming: Array<{ fileName: string; fileSize?: number | null }>
  ): Promise<LocalSkipDownloadItem[]> {
    const existing = await this.readLocalSkipDownloads();
    const map = new Map<string, LocalSkipDownloadItem>(existing.map(item => [item.fileName, item]));
    const now = Date.now();
    for (const raw of incoming || []) {
      const name = raw?.fileName?.trim();
      if (!name) continue;
      map.set(name, {
        fileName: name,
        fileSize: raw.fileSize ?? map.get(name)?.fileSize ?? null,
        updatedAt: now,
      });
    }
    const next = Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    await this.writeLocalSkipDownloads(next);
    return next;
  }

  private async removeLocalSkipDownloads(fileNames: string[]): Promise<LocalSkipDownloadItem[]> {
    const toRemove = new Set((fileNames || []).map(name => name?.trim()).filter(Boolean));
    const existing = await this.readLocalSkipDownloads();
    const next = existing.filter(item => !toRemove.has(item.fileName));
    await this.writeLocalSkipDownloads(next);
    return next;
  }

  /** 本地快速诊断缺失资源的同步状态（不发网络请求），供正文占位卡片展示准确提示与按需下载入口。 */
  private async inspectResourceFile(
    options: ResourceSyncOptions | null,
    fileName: string
  ): Promise<MissingResourceInfo> {
    const trimmed = fileName?.trim() ?? "";
    if (!trimmed) return { fileName: trimmed, reason: "missing", canDownload: false };
    try {
      assertFileName(trimmed);
    } catch {
      return { fileName: trimmed, reason: "missing", canDownload: false };
    }
    const localPath = path.join(this.owner().root, RESOURCE_PREFIX, trimmed);
    if (await pathExists(localPath)) {
      return { fileName: trimmed, reason: "present", canDownload: false };
    }
    const blacklist = this.getResourceBlacklist();
    if (blacklist.has(trimmed)) {
      return { fileName: trimmed, reason: "upload-excluded", canDownload: false };
    }
    const skipDownloads = await this.readLocalSkipDownloads();
    const skippedEntry = skipDownloads.find(item => item.fileName === trimmed);
    if (skippedEntry) {
      return {
        fileName: trimmed,
        reason: "download-skipped",
        fileSize: skippedEntry.fileSize ?? null,
        canDownload: Boolean(options),
      };
    }
    if (options) {
      const { file } = await this.prepareStatusFile(options);
      const status = file.files[trimmed];
      if (
        status &&
        status.syncDirection === "download" &&
        status.syncStatus !== ResourceSyncStatus.Synced
      ) {
        return {
          fileName: trimmed,
          reason: "not-downloaded",
          fileSize: status.fileSize ?? null,
          canDownload: true,
        };
      }
    }
    return { fileName: trimmed, reason: "missing", canDownload: false };
  }

  private markErrorsPending(fileName?: string) {
    const retryTargets = new Set<string>();
    Object.keys(this.statuses).forEach(name => {
      if (fileName !== undefined && name !== fileName) return;
      const status = this.statuses[name];
      if (status.syncStatus === ResourceSyncStatus.Error) {
        this.statuses[name] = {
          ...status,
          syncStatus: ResourceSyncStatus.Pending,
          errorMessage: null,
        };
        retryTargets.add(name);
      } else if (status.syncStatus === ResourceSyncStatus.Syncing) {
        this.statuses[name] = {
          ...status,
          syncStatus: ResourceSyncStatus.Pending,
        };
        retryTargets.add(name);
      }
    });
    return retryTargets;
  }

  private getResourceBlacklist() {
    const db = databaseModule.getDatabase(this.owner().name);
    if (!db) return new Set<string>();
    try {
      const rows = db.prepare("SELECT file_name FROM resource_sync_blacklist").all() as Array<{
        file_name: string;
      }>;
      return new Set(rows.map(row => row.file_name));
    } catch (error) {
      log.error("[resource-sync] load blacklist failed", error);
      return new Set<string>();
    }
  }

  private async prepareStatusFile(options: ResourceSyncOptions): Promise<StatusFileMeta> {
    const location = this.owner();
    const statusDir = path.join(location.root, STATUS_DIR_NAME, location.id);
    await ensureDir(statusDir);
    const statusInfo = this.getStatusFileName(options);
    const { fileName, config } = statusInfo;
    const statusPath = path.join(statusDir, fileName);
    let statusFile: ISyncStatusFile = {
      provider: options.provider,
      config: this.ensureConfigStrings(config),
      lastSyncTime: null,
      files: {},
    };

    if (await pathExists(statusPath)) {
      try {
        const content = await fs.readFile(statusPath, "utf-8");
        const parsed = JSON.parse(content) as ISyncStatusFile;
        statusFile = {
          provider: options.provider,
          config: this.ensureConfigStrings(config),
          lastSyncTime: parsed.lastSyncTime || null,
          files: parsed.files || {},
          issues: parsed.issues,
        };
      } catch (error) {
        // 首次运行没有状态文件属预期；文件损坏时增量状态作废，可能触发全量重传
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          log.warn(`[resource-sync] 同步状态文件读取失败，按空状态处理: ${statusPath}`, error);
      }
    }

    Object.keys(statusFile.files).forEach(name => {
      const status = statusFile.files[name];
      if (status.syncStatus === ResourceSyncStatus.Syncing) {
        statusFile.files[name] = {
          ...status,
          syncStatus: ResourceSyncStatus.Pending,
        };
      }
      if (typeof status.retryCount !== "number") {
        statusFile.files[name].retryCount = 0;
      }
    });

    return { path: statusPath, file: statusFile };
  }

  private getStatusFileName(options: ResourceSyncOptions) {
    switch (options.provider) {
      case "plugin":
        return {
          fileName: pluginSyncStatusFile(options.pluginId, options.config),
          config: { pluginId: options.pluginId },
        };
      default:
        return {
          fileName: "resource-sync.json",
          config: {},
        };
    }
  }

  private ensureConfigStrings(config: Record<string, unknown>): Record<string, string> {
    const result: Record<string, string> = {};
    Object.entries(config || {}).forEach(([k, v]) => {
      result[k] = typeof v === "undefined" ? "" : String(v);
    });
    return result;
  }

  private async buildPlan(
    adapter: ProviderAdapter,
    retryTargets?: Set<string> | null,
    blacklist?: Set<string> | null,
    localSkipDownloads?: Set<string> | null,
    policy?: { thresholdMB: number; approvedLargeFiles?: ReadonlySet<string> }
  ): Promise<{ tasks: SyncTask[]; summary: ResourceSyncPlan }> {
    const resourcesDir = path.join(this.owner().root, RESOURCE_PREFIX);
    await ensureDir(resourcesDir);

    const { names: referenced, issues } = await this.referencedNames();
    if (this.statusMeta) this.statusMeta.file.issues = issues;
    const failedFiles = new Map<string, { message: string; direction: "upload" | "download" }>();
    const localFiles = await this.scanLocalFiles(resourcesDir, referenced, (name, error) => {
      failedFiles.set(name, {
        message: this.logResourceFailure(path.join(resourcesDir, name), "read", error),
        direction: "upload",
      });
    });
    const localSizes = new Map(localFiles.map(file => [file.name, file.size]));
    const syncedLocal = new Set(
      localFiles
        .filter(file => this.statuses[file.name]?.syncStatus === ResourceSyncStatus.Synced)
        .map(file => file.name)
    );
    const required = new Set([...referenced, ...localFiles.map(file => file.name)]);
    for (const name of failedFiles.keys()) required.delete(name);
    const manifestCache = this.statusMeta
      ? await this.loadManifestCache(this.statusMeta.path)
      : new Map<string, CachedRemoteManifest>();
    let cacheDirty = false;
    let remoteFiles: IRemoteFileInfo[];
    try {
      remoteFiles = await adapter.list(RESOURCE_OBJECT_PREFIX, required, {
        localSizes,
        syncedLocal,
        manifestCache,
        onCacheDirty: () => {
          cacheDirty = true;
        },
        isCancelled: () => this.cancelRequested,
        onError: (name, error) => {
          failedFiles.set(name, {
            message: this.logResourceFailure(name, "compare", error),
            direction: localSizes.has(name) ? "upload" : "download",
          });
        },
      });
    } finally {
      if (cacheDirty && this.statusMeta) {
        await this.saveManifestCache(this.statusMeta.path, manifestCache);
      }
    }
    const remoteMap = new Map<string, IRemoteFileInfo>(remoteFiles.map(item => [item.name, item]));

    const newStatuses: Record<string, IFileSyncStatus> = {};
    const candidates: SyncTask[] = [];
    const limitToRetry = !!retryTargets;
    const blacklistSet = blacklist ?? new Set<string>();
    const skipDownloadSet = localSkipDownloads ?? new Set<string>();
    const thresholdMB = normalizeLargeFileThresholdMB(policy?.thresholdMB);
    let skippedCount = 0;

    for (const [name, failure] of failedFiles) {
      if (blacklistSet.has(name) || (failure.direction === "download" && skipDownloadSet.has(name)))
        continue;
      newStatuses[name] = {
        syncStatus: ResourceSyncStatus.Error,
        syncDirection: failure.direction,
        fileSize: localSizes.get(name) ?? this.statuses[name]?.fileSize ?? null,
        lastSyncTime: this.statuses[name]?.lastSyncTime ?? null,
        errorMessage: failure.message,
        retryCount: (this.statuses[name]?.retryCount ?? 0) + 1,
      };
    }

    for (const local of localFiles) {
      if (failedFiles.has(local.name)) continue;
      if (blacklistSet.has(local.name)) {
        remoteMap.delete(local.name);
        continue;
      }
      const remote = remoteMap.get(local.name);
      if (remote) {
        remoteMap.delete(local.name);
        newStatuses[local.name] = {
          syncStatus: ResourceSyncStatus.Synced,
          syncDirection: null,
          fileSize: local.size,
          lastSyncTime: this.statuses[local.name]?.lastSyncTime || Date.now(),
          errorMessage: null,
          retryCount: this.statuses[local.name]?.retryCount || 0,
        };
        skippedCount++;
        continue;
      }

      const existing = this.statuses[local.name];
      const status = this.initStatus(existing, "upload", local.size);
      newStatuses[local.name] = status;
      if (
        status.syncStatus === ResourceSyncStatus.Pending &&
        (!limitToRetry || retryTargets?.has(local.name))
      ) {
        candidates.push({
          name: local.name,
          direction: "upload",
          localPath: local.path,
          remotePath: await resourceManifestObject(local.name, chunkDigest),
          size: local.size,
        });
      }
    }

    remoteMap.forEach((remote, name) => {
      if (failedFiles.has(name) || blacklistSet.has(name) || skipDownloadSet.has(name)) {
        return;
      }
      const existing = this.statuses[name];
      const status = this.initStatus(existing, "download", remote.size || 0);
      newStatuses[name] = status;
      if (
        status.syncStatus === ResourceSyncStatus.Pending &&
        (!limitToRetry || retryTargets?.has(name))
      ) {
        candidates.push({
          name,
          direction: "download",
          localPath: path.join(resourcesDir, name),
          remotePath: remote.path,
          size: remote.size || 0,
        });
      }
    });

    const classified = classifyResourceCandidates({
      candidates,
      thresholdMB,
      uploadBlacklist: blacklistSet,
      localSkipDownloads: skipDownloadSet,
      approvedLargeFiles: policy?.approvedLargeFiles,
    });
    const tasks = [...classified.normal, ...classified.approvedLarge];
    const largePending = classified.undecidedLarge
      .map(item => ({ name: item.name, direction: item.direction, size: item.size }))
      .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));

    const summary: ResourceSyncPlan = {
      thresholdMB,
      normalUploadCount: classified.normal.filter(t => t.direction === "upload").length,
      normalDownloadCount: classified.normal.filter(t => t.direction === "download").length,
      normalTotalBytes: classified.normal.reduce((sum, t) => sum + t.size, 0),
      largePending,
    };

    this.statuses = newStatuses;
    this.progress.totalFiles = tasks.length;
    this.progress.uploadCount = tasks.filter(task => task.direction === "upload").length;
    this.progress.downloadCount = tasks.length - this.progress.uploadCount;
    this.progress.skippedCount = skippedCount;
    this.progress.errorCount =
      issues.length +
      Object.entries(newStatuses).filter(
        ([name, file]) =>
          file.syncStatus === ResourceSyncStatus.Error &&
          (!retryTargets || retryTargets.has(name) || failedFiles.has(name))
      ).length;
    return { tasks, summary };
  }

  private initStatus(
    existing: IFileSyncStatus | undefined,
    direction: "upload" | "download",
    size: number
  ): IFileSyncStatus {
    const status: IFileSyncStatus = existing
      ? { ...existing }
      : {
          syncStatus: ResourceSyncStatus.Pending,
          syncDirection: direction,
          fileSize: size,
          lastSyncTime: null,
          errorMessage: null,
          retryCount: 0,
        };
    status.syncDirection = direction;
    status.fileSize = size;
    if (status.syncStatus !== ResourceSyncStatus.Error) {
      status.syncStatus = ResourceSyncStatus.Pending;
      status.errorMessage = null;
    }
    return status;
  }

  private logResourceFailure(
    resource: string,
    stage: "reference" | "read" | "compare" | "upload" | "download",
    error: unknown
  ): string {
    const message = diagnosticText(error instanceof Error ? error.message : String(error));
    log.warn("[resource-sync] resource failed", {
      databaseName: this.location?.name,
      locationId: this.location?.locationId,
      stage,
      resource: diagnosticText(resource),
      message,
    });
    return message;
  }

  private async referencedNames(): Promise<{ names: Set<string>; issues: ResourceSyncIssue[] }> {
    const location = this.owner();
    const references = await collectLibraryResourceReferences(location);
    const context = resourceContextForLocation(location);
    const directory = path.join(location.root, RESOURCE_PREFIX);
    const names = new Set<string>();
    const issues: ResourceSyncIssue[] = [];
    for (const value of references.values) {
      try {
        const filename = resolveLibraryResourcePath(value, context);
        if (!path.isAbsolute(filename)) continue;
        const relative = path.relative(directory, filename);
        // 保留现有平铺资源协议；协作的嵌套资产继续由原协作传输负责。
        if (
          !relative ||
          path.basename(relative) !== relative ||
          relative === "." ||
          relative === ".."
        )
          continue;
        assertFileName(relative);
        names.add(relative);
      } catch (error) {
        issues.push({
          resource: diagnosticText(value),
          message: this.logResourceFailure(value, "reference", error),
        });
      }
    }
    return { names, issues };
  }

  private async scanLocalFiles(
    baseDir: string,
    referenced?: ReadonlySet<string>,
    onError?: (name: string, error: unknown) => void
  ) {
    const location = this.owner();
    const selected =
      location.layout === "legacy"
        ? (referenced ?? (await this.referencedNames()).names)
        : undefined;
    const entries = await fs.readdir(baseDir, { withFileTypes: true });
    const files: Array<{ name: string; path: string; size: number }> = [];

    for (const entry of entries) {
      if (entry.isFile() && (!selected || selected.has(entry.name))) {
        const fullPath = path.join(baseDir, entry.name);
        try {
          assertFileName(entry.name);
          const stat = await fs.stat(fullPath);
          files.push({ name: entry.name, path: fullPath, size: stat.size });
        } catch (error) {
          if (onError) onError(entry.name, error);
          else this.logResourceFailure(fullPath, "read", error);
        }
      }
    }

    return files;
  }

  private async executeTasks(tasks: SyncTask[]) {
    const executor = this.executor;
    if (!executor || !this.adapter) return;
    const promises = tasks.map(task => executor.execute(() => this.runTask(task)));
    await Promise.allSettled(promises);
  }

  private async runTask(task: SyncTask) {
    if (!this.adapter) return;
    if (this.cancelRequested) return;

    this.statuses[task.name] = {
      ...(this.statuses[task.name] || this.initStatus(undefined, task.direction, task.size)),
      syncStatus: ResourceSyncStatus.Syncing,
      errorMessage: null,
    };
    this.progress.currentFile = task.name;

    try {
      const check = () => {
        this.owner();
        if (this.cancelRequested) throw new DOMException("资源同步已取消", "AbortError");
      };
      if (task.direction === "upload")
        await this.adapter.uploadPath(task.remotePath, task.localPath, check);
      else await this.adapter.downloadPath(task.remotePath, task.localPath, check);
      this.statuses[task.name] = {
        ...(this.statuses[task.name] || this.initStatus(undefined, task.direction, task.size)),
        syncStatus: ResourceSyncStatus.Synced,
        lastSyncTime: Date.now(),
        errorMessage: null,
        retryCount: 0,
      };
    } catch (error) {
      const message = this.logResourceFailure(task.localPath, task.direction, error);
      if (this.cancelRequested) return;
      if (task.direction === "download" && this.statusMeta) {
        await this.dropCachedManifest(this.statusMeta.path, task.remotePath);
      }
      const previous = this.statuses[task.name];
      this.statuses[task.name] = {
        ...(previous || this.initStatus(undefined, task.direction, task.size)),
        syncStatus: ResourceSyncStatus.Error,
        errorMessage: message || "同步失败",
        retryCount: (previous?.retryCount || 0) + 1,
      };
    } finally {
      if (this.cancelRequested) {
        const current = this.statuses[task.name];
        if (current && current.syncStatus === ResourceSyncStatus.Syncing) {
          this.statuses[task.name] = {
            ...current,
            syncStatus: ResourceSyncStatus.Pending,
            errorMessage: null,
          };
        }
      }
      const fileStatus = this.statuses[task.name].syncStatus;
      if (fileStatus === ResourceSyncStatus.Error) this.progress.errorCount++;
      if (fileStatus !== ResourceSyncStatus.Pending) this.progress.processedFiles++;
      this.progress.currentFile =
        Object.keys(this.statuses).find(
          name => this.statuses[name].syncStatus === ResourceSyncStatus.Syncing
        ) ?? null;
      await this.saveStatusFile();
    }
  }

  private manifestCachePath(statusPath: string): string {
    return statusPath.endsWith(".json")
      ? statusPath.replace(/\.json$/, ".manifests.json")
      : `${statusPath}.manifests.json`;
  }

  private async loadManifestCache(statusPath: string): Promise<Map<string, CachedRemoteManifest>> {
    const cachePath = this.manifestCachePath(statusPath);
    if (!(await pathExists(cachePath))) return new Map();
    try {
      const parsed = JSON.parse(await fs.readFile(cachePath, "utf-8")) as Record<
        string,
        CachedRemoteManifest
      >;
      const cache = new Map<string, CachedRemoteManifest>();
      if (parsed && typeof parsed === "object") {
        for (const [key, value] of Object.entries(parsed)) {
          if (
            value &&
            typeof value.name === "string" &&
            typeof value.size === "number" &&
            Number.isFinite(value.size) &&
            value.size >= 0
          ) {
            cache.set(key, { name: value.name, size: value.size });
          }
        }
      }
      return cache;
    } catch {
      return new Map();
    }
  }

  private async saveManifestCache(
    statusPath: string,
    cache: Map<string, CachedRemoteManifest>
  ): Promise<void> {
    const cachePath = this.manifestCachePath(statusPath);
    const tmpPath = `${cachePath}.tmp`;
    try {
      await ensureDir(path.dirname(cachePath));
      const payload = Object.fromEntries(cache.entries());
      await fs.writeFile(tmpPath, JSON.stringify(payload), "utf-8");
      await fs.rename(tmpPath, cachePath);
    } catch {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }

  private async dropCachedManifest(statusPath: string, objectPath: string): Promise<void> {
    const cache = await this.loadManifestCache(statusPath);
    if (cache.delete(objectPath)) {
      await this.saveManifestCache(statusPath, cache);
    }
  }

  private async saveStatusFile() {
    if (!this.statusMeta) return;
    const content: ISyncStatusFile = {
      ...this.statusMeta.file,
      files: this.statuses,
    };
    await fs.writeFile(this.statusMeta.path, JSON.stringify(content, null, 2), "utf-8");
    this.statusMeta.file = content;
  }

  private notifyProgress() {
    if (!this.backendServer) return;
    this.backendServer.sendNotification("resource-sync:progress-update", {
      databaseName: this.location?.name,
      locationId: this.location?.locationId,
      progress: this.progress,
    });
  }
}

export default new ResourceSyncModule();
