import { libraryRequestHandler } from "../services/library-storage/request";
import { modelStorage } from "../services/model-storage";
import { ipcMain } from "electron";
import path from "path";
import fs from "fs-extra";
import log from "electron-log";
import localInference from "./local-inference";
import embeddingIndexOrchestrator from "./embedding-index-orchestrator";
import {
  EMBEDDING_MODELS,
  getEmbeddingModelEntry,
  GgufModelEntry,
} from "./local-inference/model-registry";
import {
  downloadRepoFiles,
  listRepoFiles,
  DownloadCancelledError,
  DownloadSource,
} from "../utils/model-download";
import { Module } from "../types/module";
import { parsePerfTrace } from "../../../shared/perf-diagnostics";
import { withPerfTrace } from "./perf-record";

export type EmbeddingDownloadSource = DownloadSource;

export interface EmbeddingModelInfo {
  name: string;
  label: string;
  description: string;
  size: string;
  dimensions: number;
  recommended?: boolean;
  downloaded: boolean;
  modelscope: string;
  huggingface: string;
}

export interface EmbeddingDownloadProgress {
  modelName: string;
  type: "progress";
  percentage: number;
  message: string;
  downloadedBytes?: number;
  totalBytes?: number;
  source?: EmbeddingDownloadSource;
}

export interface EmbeddingDownloadResult {
  success: boolean;
  model_dir?: string;
  error?: string;
}

interface DownloadContext {
  source: EmbeddingDownloadSource;
  controller: AbortController;
}

class EmbeddingModelManagerService {
  private get modelsDir(): string {
    return modelStorage.directory("embedding");
  }
  private activeDownloads: Map<string, DownloadContext>;

  constructor() {
    this.activeDownloads = new Map();
  }

  getModelsDir() {
    return this.modelsDir;
  }

  private isEntryDownloaded(modelsDir: string, entry: GgufModelEntry): boolean {
    return fs.existsSync(path.join(modelsDir, entry.name, entry.file));
  }

  private toEmbeddingModelInfo(entry: GgufModelEntry): EmbeddingModelInfo {
    return {
      name: entry.name,
      label: entry.label,
      description: entry.description,
      size: entry.size,
      dimensions: entry.dimensions || 0,
      recommended: entry.recommended,
      downloaded: this.isEntryDownloaded(this.modelsDir, entry),
      modelscope: entry.modelscope,
      huggingface: entry.huggingface,
    };
  }

  /**
   * 从指定源下载注册表中的单个 GGUF 模型文件
   */
  private async downloadGgufModel(options: {
    entry: GgufModelEntry;
    source: EmbeddingDownloadSource;
    outputDir: string;
    onProgress?: (progress: Omit<EmbeddingDownloadProgress, "modelName">) => void;
    controller: AbortController;
  }): Promise<EmbeddingDownloadResult> {
    const { entry, source, outputDir, onProgress, controller } = options;

    const repoId = source === "modelscope" ? entry.modelscope : entry.huggingface;
    const filePath = source === "modelscope" ? entry.modelscopePath : entry.huggingfacePath;

    // 先列出仓库文件以获取大小（用于真实百分比）
    const repoFiles = await listRepoFiles(source, repoId, controller.signal);
    const target = repoFiles.find(file => file.path === filePath);
    if (!target) {
      throw new Error(`模型文件 ${repoId}/${filePath} 不存在于 ${source}`);
    }

    try {
      await downloadRepoFiles({
        source,
        repoId,
        files: [target],
        targetDir: outputDir,
        rootDir: entry.name,
        onProgress: progress => {
          onProgress?.({
            type: "progress",
            percentage: progress.percentage,
            message: progress.message,
            downloadedBytes: progress.downloadedBytes,
            totalBytes: progress.totalBytes,
            source: progress.source,
          });
        },
        signal: controller.signal,
      });
      const modelDir = path.join(outputDir, entry.name);
      const downloaded = path.join(modelDir, filePath);
      const canonical = path.join(modelDir, entry.file);
      if (downloaded !== canonical) await fs.rename(downloaded, canonical);
      // 下载成功后恢复可能被跳过的索引重建
      embeddingIndexOrchestrator.notifyEmbeddingProviderReady();
      return { success: true, model_dir: modelDir };
    } catch (error) {
      if (error instanceof DownloadCancelledError || controller.signal.aborted) {
        return { success: false, error: "Download cancelled" };
      }
      throw error;
    }
  }

  async getModels(): Promise<EmbeddingModelInfo[]> {
    return modelStorage.use("embedding", () => this.getModelsAtDirectory());
  }

  private async getModelsAtDirectory(): Promise<EmbeddingModelInfo[]> {
    log.info("[EmbeddingModelManager] Fetch embedding model list", {
      modelsDir: this.modelsDir,
    });
    return Object.values(EMBEDDING_MODELS).map(entry => this.toEmbeddingModelInfo(entry));
  }

  async downloadModel(
    modelName: string,
    source: EmbeddingDownloadSource,
    onProgress?: (progress: EmbeddingDownloadProgress) => void
  ): Promise<EmbeddingDownloadResult> {
    return modelStorage.use("embedding", () =>
      this.downloadModelAtDirectory(modelName, source, onProgress)
    );
  }

  private async downloadModelAtDirectory(
    modelName: string,
    source: EmbeddingDownloadSource,
    onProgress?: (progress: EmbeddingDownloadProgress) => void
  ): Promise<EmbeddingDownloadResult> {
    if (this.activeDownloads.has(this.modelsDir + "\0" + modelName)) {
      return {
        success: false,
        error: `Model ${modelName} is already being downloaded`,
      };
    }

    const entry = getEmbeddingModelEntry(modelName);
    if (!entry) {
      return { success: false, error: `Unknown embedding model: ${modelName}` };
    }

    const controller = new AbortController();
    this.activeDownloads.set(this.modelsDir + "\0" + modelName, { source, controller });

    try {
      return await this.downloadGgufModel({
        entry,
        source,
        outputDir: this.modelsDir,
        controller,
        onProgress: progress => {
          onProgress?.({ modelName, ...progress });
        },
      });
    } catch (error) {
      // 取消属预期路径
      if (!controller.signal.aborted)
        log.error("[EmbeddingModelManager] Download failed", {
          modelName,
          error: error instanceof Error ? error.message : String(error),
        });
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      this.activeDownloads.delete(this.modelsDir + "\0" + modelName);
    }
  }

  async cancelDownload(modelName: string): Promise<boolean> {
    const task = this.activeDownloads.get(this.modelsDir + "\0" + modelName);
    if (!task) {
      return false;
    }
    task.controller.abort();
    this.activeDownloads.delete(this.modelsDir + "\0" + modelName);
    return true;
  }

  async deleteModel(modelName: string): Promise<boolean> {
    return modelStorage.exclusive("embedding", () =>
      modelStorage.use("embedding", () => this.deleteModelAtDirectory(modelName))
    );
  }

  private async deleteModelAtDirectory(modelName: string): Promise<boolean> {
    const entry = getEmbeddingModelEntry(modelName);
    if (!entry) {
      return false;
    }
    const modelDir = path.join(this.modelsDir, entry.name);
    if (!(await fs.pathExists(modelDir))) {
      return false;
    }
    await modelStorage.assertModelRemovable("embedding");
    await fs.remove(modelDir);
    return true;
  }

  async isModelDownloaded(modelName: string): Promise<boolean> {
    return modelStorage.use("embedding", () => this.isModelDownloadedAtDirectory(modelName));
  }

  private async isModelDownloadedAtDirectory(modelName: string): Promise<boolean> {
    const entry = getEmbeddingModelEntry(modelName);
    if (!entry) {
      return false;
    }
    return this.isEntryDownloaded(this.modelsDir, entry);
  }

  async getDownloadedModels(): Promise<string[]> {
    return modelStorage.use("embedding", () => this.getDownloadedModelsAtDirectory());
  }

  private async getDownloadedModelsAtDirectory(): Promise<string[]> {
    const downloaded: string[] = [];
    for (const entry of Object.values(EMBEDDING_MODELS)) {
      if (this.isEntryDownloaded(this.modelsDir, entry)) {
        downloaded.push(entry.name);
      }
    }
    return downloaded;
  }

  async health(modelName: string, devicePolicy: "auto" | "cpu" | "cuda") {
    return localInference.embeddingHealth({
      modelDir: this.modelsDir,
      modelName,
      devicePolicy,
    });
  }

  isDownloading(modelName: string): boolean {
    return this.activeDownloads.has(this.modelsDir + "\0" + modelName);
  }
}

class EmbeddingModelManagerModule implements Module {
  name: string;
  private service: EmbeddingModelManagerService;

  constructor() {
    this.name = "embedding-model-manager";
    this.service = new EmbeddingModelManagerService();
  }

  async init() {
    registerLibraryHandler("embedding-model-get-models", async () => {
      try {
        const models = await this.service.getModels();
        return { success: true, data: models };
      } catch (error) {
        log.error("[EmbeddingModelManager] Failed to get embedding model list", {
          error: error instanceof Error ? error.message : String(error),
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler(
      "embedding-model-download",
      async (
        event,
        modelName: string,
        source: EmbeddingDownloadSource
      ): Promise<EmbeddingDownloadResult> => {
        try {
          return await this.service.downloadModel(modelName, source, progress => {
            event.sender.send("embedding-model-download-progress", progress);
          });
        } catch (error) {
          log.error("[EmbeddingModelManager] Download command failed", {
            modelName,
            error: error instanceof Error ? error.message : String(error),
          });
          return {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    );

    registerLibraryHandler("embedding-model-cancel", async (_event, modelName: string) => {
      const success = await this.service.cancelDownload(modelName);
      return { success };
    });

    registerLibraryHandler("embedding-model-delete", async (_event, modelName: string) => {
      try {
        const success = await this.service.deleteModel(modelName);
        return { success };
      } catch (error) {
        log.error("[EmbeddingModelManager] Delete failed", {
          modelName,
          error: error instanceof Error ? error.message : String(error),
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler("embedding-model-get-dir", async () => {
      return this.service.getModelsDir();
    });

    registerLibraryHandler(
      "embedding-model-health",
      async (
        event,
        modelName: string,
        devicePolicy: "auto" | "cpu" | "cuda" = "auto",
        trace?: unknown
      ) => {
        try {
          return await withPerfTrace(
            parsePerfTrace(trace),
            {
              pid: process.pid,
              type: "main",
              webContentsId: event.sender.id,
            },
            () => this.service.health(modelName, devicePolicy)
          );
        } catch (error) {
          log.error("[EmbeddingModelManager] Health check failed", {
            modelName,
            devicePolicy,
            error: error instanceof Error ? error.message : String(error),
          });
          return {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    );

    registerLibraryHandler("embedding-model-is-downloaded", async (_event, modelName: string) => {
      return this.service.isModelDownloaded(modelName);
    });

    registerLibraryHandler("embedding-model-get-downloaded", async () => {
      return this.service.getDownloadedModels();
    });

    registerLibraryHandler("embedding-model-is-downloading", (_event, modelName: string) => {
      return this.service.isDownloading(modelName);
    });
  }
}

export default new EmbeddingModelManagerModule();

const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));
