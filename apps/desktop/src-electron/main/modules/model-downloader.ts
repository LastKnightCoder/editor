import { libraryRequestHandler } from "../services/library-storage/request";
/**
 * 模型下载服务模块
 *
 * 功能:
 * - 从 ModelScope/HuggingFace 下载 Whisper 模型
 * - 下载预编译的 faster-whisper 程序
 * - 下载进度追踪
 * - 模型管理（列表、删除）
 */

import { ipcMain } from "electron";
import path from "path";
import fs from "fs-extra";
import { Module } from "../types/module";
import sevenZip from "../utils/seven-zip";
import { qwenAssets, qwenAssetReady, downloadQwenAsset } from "../services/qwen/assets";
import {
  ensureQwenRuntime,
  qwenRuntimeBytes,
  qwenRuntimeReady,
  qwenSupported,
} from "../services/qwen/runtime";
import { qwenRuntimeDevice, qwenRuntimeId } from "../../../shared/local-transcription";
import { downloadRepoFiles, streamToFile } from "../utils/model-download";
import { whisperRuntimeAssets } from "../services/transcription-runtime-catalog";
import { MODEL_CONFIG } from "../services/transcription-models";
import { modelStorage } from "../services/model-storage";

export type DownloadSource = "modelscope" | "huggingface";

export interface ModelInfo {
  name: string;
  label: string;
  size: string;
  description: string;
  recommended?: boolean;
  downloaded: boolean;
  modelscope: string;
  huggingface: string;
}

export interface DownloadProgress {
  type: "progress";
  percentage: number;
  message: string;
}

export interface DownloadResult {
  success: boolean;
  model_dir?: string;
  error?: string;
}

// 预编译程序相关类型
export interface ProgramInfo {
  name: string;
  label: string;
  type: "GPU" | "CPU";
  size: string;
  downloadUrl: string;
  fileName: string;
  isArchive: boolean;
  executableName: string;
  extractDir?: string;
  downloaded: boolean;
  platforms?: string[];
  arch?: string[];
  engine?: "faster-whisper";
}

export interface ProgramDownloadProgress {
  programName: string;
  percentage: number;
  message: string;
  downloadedBytes: number;
  totalBytes: number;
}

export const PROGRAM_CONFIG: Record<string, Omit<ProgramInfo, "downloaded">> = {
  // faster-whisper（仅 Windows）
  "faster-whisper-xxl": {
    name: "faster-whisper-xxl",
    label: "GPU + CPU 版本",
    type: "GPU",
    size: "1.35GB",
    downloadUrl:
      "https://modelscope.cn/models/bkfengg/whisper-cpp/resolve/master/Faster-Whisper-XXL_r245.2_windows.7z",
    fileName: "Faster-Whisper-XXL_r245.2_windows.7z",
    isArchive: true,
    executableName: "faster-whisper-xxl.exe",
    extractDir: "Faster-Whisper-XXL",
    platforms: ["win32"],
    engine: "faster-whisper",
  },
  "faster-whisper-cpu": {
    name: "faster-whisper-cpu",
    label: "CPU 版本",
    type: "CPU",
    size: "78.7MB",
    downloadUrl:
      "https://modelscope.cn/models/bkfengg/whisper-cpp/resolve/master/whisper-faster.exe",
    fileName: "faster-whisper.exe",
    isArchive: false,
    executableName: "faster-whisper.exe",
    platforms: ["win32"],
    engine: "faster-whisper",
  },
};

/** 下载任务信息 */
interface DownloadTask {
  modelName: string;
  source: DownloadSource;
  controller: AbortController;
}

class ModelDownloaderService {
  private get modelsDir(): string {
    return modelStorage.directory("transcription");
  }
  private activeDownloads: Map<string, DownloadTask>;

  constructor() {
    this.activeDownloads = new Map();
  }

  /**
   * 下载模型仓库快照（ModelScope / HuggingFace）
   */
  async downloadModel(
    modelName: string,
    source: DownloadSource,
    onProgress?: (progress: DownloadProgress) => void
  ): Promise<DownloadResult> {
    return modelStorage.use("transcription", () =>
      this.downloadModelAtDirectory(modelName, source, onProgress)
    );
  }

  private async downloadModelAtDirectory(
    modelName: string,
    source: DownloadSource,
    onProgress?: (progress: DownloadProgress) => void
  ): Promise<DownloadResult> {
    const config = MODEL_CONFIG[modelName];
    const qwen = qwenAssets.find(asset => asset.name === modelName);
    const device =
      process.platform === "win32" && qwenSupported() ? qwenRuntimeDevice(modelName) : undefined;
    if (!qwen && !device && !Object.hasOwn(MODEL_CONFIG, modelName))
      return { success: false, error: `Unknown model: ${modelName}` };
    const modelId = qwen?.huggingface || config?.[source];
    if (!device && !modelId)
      return { success: false, error: `Model ${modelName} not available on ${source}` };

    if (this.activeDownloads.has(this.modelsDir + "\0" + modelName)) {
      return {
        success: false,
        error: `Model ${modelName} is already being downloaded`,
      };
    }

    console.log("[ModelDownloader] Downloading model via Node");

    const task: DownloadTask = { modelName, source, controller: new AbortController() };
    this.activeDownloads.set(this.modelsDir + "\0" + modelName, task);

    try {
      if (device) {
        await ensureQwenRuntime(
          task.controller.signal,
          (received, message) =>
            onProgress?.({
              type: "progress",
              percentage: Math.min(99, Math.floor((100 * received) / qwenRuntimeBytes(device))),
              message,
            }),
          device
        );
        return { success: true };
      }
      if (qwen) {
        const model_dir = await downloadQwenAsset(
          this.modelsDir,
          qwen,
          source,
          task.controller.signal,
          (percentage, message) => onProgress?.({ type: "progress", percentage, message })
        );
        return { success: true, model_dir };
      }
      const fileFilter = source === "modelscope" ? config.modelscopeFiles : config.huggingfaceFiles;
      const modelDir = await downloadRepoFiles({
        source,
        repoId: modelId,
        files: fileFilter?.map(filePath => ({ path: filePath })),
        targetDir: this.modelsDir,
        rootDir: modelName,
        onProgress: progress => {
          onProgress?.({
            type: "progress",
            percentage: progress.percentage,
            message: progress.message || `下载中... ${progress.percentage}%`,
          });
        },
        signal: task.controller.signal,
      });
      return { success: true, model_dir: modelDir };
    } catch (error) {
      if (task.controller.signal.aborted) {
        return { success: false, error: "Download cancelled" };
      }
      throw error;
    } finally {
      this.activeDownloads.delete(this.modelsDir + "\0" + modelName);
    }
  }

  /**
   * 取消下载
   * 通过 WebSocket 发送取消请求到 Python 服务
   */
  async cancelDownload(modelName: string): Promise<boolean> {
    const task = this.activeDownloads.get(this.modelsDir + "\0" + modelName);
    if (!task) {
      return false;
    }

    task.controller.abort();
    console.log(`[ModelDownloader] Download aborted: ${modelName}`);

    return true;
  }

  /**
   * 检查模型是否已下载
   */
  async isModelDownloaded(modelName: string): Promise<boolean> {
    return modelStorage.use("transcription", () => this.isModelDownloadedAtDirectory(modelName));
  }

  private async isModelDownloadedAtDirectory(modelName: string): Promise<boolean> {
    const device = qwenRuntimeDevice(modelName);
    if (device)
      return process.platform === "win32" && qwenSupported() && (await qwenRuntimeReady(device));
    const config = MODEL_CONFIG[modelName];
    const qwen = qwenAssets.find(asset => asset.name === modelName);
    if (qwen) return qwenAssetReady(this.modelsDir, qwen);
    if (!Object.hasOwn(MODEL_CONFIG, modelName)) return false;
    const marker =
      config?.engine === "whisper-cpp" ? config.markerFile || "ggml-model.bin" : "model.bin";
    const modelPath = path.join(this.modelsDir, modelName, marker);
    return fs.pathExists(modelPath);
  }

  /**
   * 获取所有模型信息（包含下载状态，按平台过滤）
   */
  async getModels(): Promise<ModelInfo[]> {
    return modelStorage.use("transcription", () => this.getModelsAtDirectory());
  }

  private async getModelsAtDirectory(): Promise<ModelInfo[]> {
    const models: ModelInfo[] = [];

    for (const [name, config] of Object.entries(MODEL_CONFIG)) {
      if (config.platforms && !config.platforms.includes(process.platform)) {
        continue;
      }
      const downloaded = await this.isModelDownloaded(name);
      models.push({
        name,
        label: config.label,
        size: config.size,
        description: config.description,
        recommended: config.recommended,
        downloaded,
        modelscope: config.modelscope,
        huggingface: config.huggingface,
      });
    }

    if (qwenSupported())
      for (const asset of qwenAssets) {
        models.push({
          name: asset.name,
          label: asset.label,
          description: asset.description,
          size: asset.size,
          modelscope: asset.huggingface,
          huggingface: asset.huggingface,
          downloaded: await qwenAssetReady(this.modelsDir, asset),
        });
      }
    if (process.platform === "win32" && qwenSupported()) {
      for (const device of ["cpu", "gpu"] as const) {
        models.push({
          name: qwenRuntimeId(device),
          label: device === "gpu" ? "GPU 运行包" : "CPU 运行包",
          size: Math.round(qwenRuntimeBytes(device) / 1e6) + " MB",
          description: device === "gpu" ? "Vulkan 加速，使用兼容的显卡驱动" : "使用处理器转录",
          downloaded: await qwenRuntimeReady(device),
          modelscope: "",
          huggingface: "",
        });
      }
    }
    return models;
  }

  /**
   * 获取已下载的模型列表
   */
  async getDownloadedModels(): Promise<string[]> {
    return modelStorage.use("transcription", () => this.getDownloadedModelsAtDirectory());
  }

  private async getDownloadedModelsAtDirectory(): Promise<string[]> {
    const downloaded: string[] = [];

    for (const modelName of [
      ...Object.keys(MODEL_CONFIG),
      ...qwenAssets.map(asset => asset.name),
    ]) {
      if (await this.isModelDownloaded(modelName)) {
        downloaded.push(modelName);
      }
    }

    return downloaded;
  }

  /**
   * 删除模型
   */
  async deleteModel(modelName: string): Promise<boolean> {
    return modelStorage.exclusive("transcription", () =>
      modelStorage.use("transcription", () => this.deleteModelAtDirectory(modelName))
    );
  }

  private async deleteModelAtDirectory(modelName: string): Promise<boolean> {
    if (
      this.activeDownloads.has(this.modelsDir + "\0" + modelName) ||
      (!Object.hasOwn(MODEL_CONFIG, modelName) &&
        !qwenAssets.some(asset => asset.name === modelName))
    )
      return false;
    const modelPath = path.join(this.modelsDir, modelName);

    if (await fs.pathExists(modelPath)) {
      await modelStorage.assertModelRemovable("transcription");
      await fs.remove(modelPath);
      return true;
    }

    return false;
  }

  /**
   * 获取模型目录
   */
  getModelsDir(): string {
    return this.modelsDir;
  }

  /**
   * 获取模型大小（已下载的）
   */
  async getModelSize(modelName: string): Promise<number> {
    const modelPath = path.join(this.modelsDir, modelName);

    if (!(await fs.pathExists(modelPath))) {
      return 0;
    }

    let totalSize = 0;
    const files = await fs.readdir(modelPath);

    for (const file of files) {
      const filePath = path.join(modelPath, file);
      const stat = await fs.stat(filePath);
      if (stat.isFile()) {
        totalSize += stat.size;
      }
    }

    return totalSize;
  }

  /**
   * 检查是否正在下载
   */
  isDownloading(modelName: string): boolean {
    return this.activeDownloads.has(this.modelsDir + "\0" + modelName);
  }

  /**
   * 获取正在下载的模型列表
   */
  getDownloadingModels(): string[] {
    const prefix = this.modelsDir + "\0";
    return Array.from(this.activeDownloads.keys())
      .filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length));
  }

  /**
   * 获取程序目录
   */
  getProgramsDir(): string {
    return modelStorage.runtimeDirectory();
  }

  /**
   * 检查程序是否已下载
   */
  async isProgramDownloaded(programName: string): Promise<boolean> {
    return modelStorage.use("transcription", () =>
      this.isProgramDownloadedAtDirectory(programName)
    );
  }

  private async isProgramDownloadedAtDirectory(programName: string): Promise<boolean> {
    return (await this.getProgramExecutablePathAtDirectory(programName)) !== null;
  }

  /**
   * 获取程序可执行文件路径
   */
  async getProgramExecutablePath(programName: string): Promise<string | null> {
    return modelStorage.use("transcription", () =>
      this.getProgramExecutablePathAtDirectory(programName)
    );
  }

  private async getProgramExecutablePathAtDirectory(programName: string): Promise<string | null> {
    const asset = Object.values(whisperRuntimeAssets).find(value => value.id === programName);
    if (!asset) return null;
    const filename = modelStorage.runtimeFile(asset.id, asset.executable);
    const info = await fs.lstat(filename).catch(() => null);
    return info?.isFile() && !info.isSymbolicLink() && info.size > 0 ? filename : null;
  }

  /**
   * 获取已下载的程序类型列表
   */
  async getInstalledProgramTypes(): Promise<Array<"GPU" | "CPU">> {
    return modelStorage.use("transcription", () => this.getInstalledProgramTypesAtDirectory());
  }

  private async getInstalledProgramTypesAtDirectory(): Promise<Array<"GPU" | "CPU">> {
    const types: Array<"GPU" | "CPU"> = [];

    for (const [name, config] of Object.entries(PROGRAM_CONFIG)) {
      if (await this.isProgramDownloaded(name)) {
        if (!types.includes(config.type)) {
          types.push(config.type);
        }
      }
    }

    return types;
  }

  /**
   * 获取所有程序信息（包含下载状态，按平台过滤）
   */
  async getPrograms(): Promise<ProgramInfo[]> {
    return modelStorage.use("transcription", () => this.getProgramsAtDirectory());
  }

  private async getProgramsAtDirectory(): Promise<ProgramInfo[]> {
    const programs: ProgramInfo[] = [];
    const currentPlatform = process.platform;
    const currentArch = process.arch;

    for (const [name, config] of Object.entries(PROGRAM_CONFIG)) {
      // 平台过滤
      if (config.platforms && !config.platforms.includes(currentPlatform)) {
        continue;
      }
      // 架构过滤
      if (config.arch && !config.arch.includes(currentArch)) {
        continue;
      }

      const downloaded = await this.isProgramDownloaded(name);
      programs.push({
        ...config,
        downloaded,
      });
    }

    return programs;
  }

  /**
   * 解压 7z 文件（使用 7zip-min）
   */
  private async extract7z(archivePath: string, destDir: string): Promise<void> {
    return new Promise((resolve, reject) => {
      sevenZip.unpack(archivePath, destDir, (err: Error | null) => {
        if (err) {
          reject(new Error(`解压失败: ${err.message}`));
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * 下载预编译程序
   */
  async downloadProgram(
    programName: string,
    onProgress?: (progress: ProgramDownloadProgress) => void
  ): Promise<DownloadResult> {
    return modelStorage.exclusive("transcription", () =>
      modelStorage.use("transcription", () =>
        this.downloadProgramAtDirectory(programName, onProgress)
      )
    );
  }

  private async downloadProgramAtDirectory(
    programName: string,
    onProgress?: (progress: ProgramDownloadProgress) => void
  ): Promise<DownloadResult> {
    const config = PROGRAM_CONFIG[programName];
    if (!config) {
      return { success: false, error: `Unknown program: ${programName}` };
    }

    if (await this.isProgramDownloadedAtDirectory(programName)) return { success: true };
    const programsDir = this.getProgramsDir();
    await fs.ensureDir(programsDir);
    const staging = await fs.mkdtemp(path.join(programsDir, ".tau-runtime-download-"));
    const unpacked = path.join(staging, "package");
    await fs.mkdir(unpacked);
    const downloadPath = path.join(config.isArchive ? staging : unpacked, config.fileName);

    try {
      console.log(`[ModelDownloader] Downloading program: ${config.downloadUrl}`);

      await streamToFile(config.downloadUrl, downloadPath, {
        onBytes: (downloaded, total) => {
          if (onProgress) {
            const percentage = total > 0 ? Math.round((downloaded / total) * 100) : 0;
            onProgress({
              programName,
              percentage,
              message: `下载中... ${(downloaded / 1024 / 1024).toFixed(1)}MB / ${(total / 1024 / 1024).toFixed(1)}MB`,
              downloadedBytes: downloaded,
              totalBytes: total,
            });
          }
        },
      });

      // 如果是压缩包，需要解压
      if (config.isArchive) {
        if (onProgress) {
          onProgress({
            programName,
            percentage: 100,
            message: "正在解压...",
            downloadedBytes: 0,
            totalBytes: 0,
          });
        }

        await this.extract7z(downloadPath, unpacked);

        await fs.unlink(downloadPath);
      }

      console.log(`[ModelDownloader] Program downloaded successfully: ${programName}`);
      await modelStorage.installRuntime(programName, unpacked);
      return { success: true };
    } catch (error) {
      console.error(`[ModelDownloader] Program download error:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await fs.remove(staging);
    }
  }

  /**
   * 删除程序
   */
  async deleteProgram(programName: string): Promise<boolean> {
    if (!Object.hasOwn(PROGRAM_CONFIG, programName)) return false;
    return modelStorage.removeRuntime(programName);
  }
}

class ModelDownloaderModule implements Module {
  name: string;
  private service: ModelDownloaderService;

  constructor() {
    this.name = "model-downloader";
    this.service = new ModelDownloaderService();
  }

  async init() {
    registerLibraryHandler("model-downloader-qwen-hardware", async () => {
      const { detectQwenHardware } = await import("../services/qwen/hardware");
      return detectQwenHardware();
    });
    registerLibraryHandler("model-downloader-get-models", async () => {
      try {
        const models = await this.service.getModels();
        return { success: true, data: models };
      } catch (error) {
        console.error("[ModelDownloader] Get models error:", error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler(
      "model-downloader-download",
      async (event, modelName: string, source: DownloadSource) => {
        try {
          console.log(`[ModelDownloader] Starting download: ${modelName} from ${source}`);
          const result = await this.service.downloadModel(modelName, source, progress => {
            // 进度只推给渲染进程：逐次写日志会在一次下载里刷出几百行
            event.sender.send("model-download-progress", {
              modelName,
              ...progress,
            });
          });
          console.log(`[ModelDownloader] Download completed:`, result);
          return result;
        } catch (error) {
          console.error(`[ModelDownloader] Download error:`, error);
          return {
            success: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    );

    registerLibraryHandler("model-downloader-cancel", async (_event, modelName: string) => {
      const cancelled = this.service.cancelDownload(modelName);
      return { success: cancelled };
    });

    registerLibraryHandler("model-downloader-is-downloaded", async (_event, modelName: string) => {
      return this.service.isModelDownloaded(modelName);
    });

    registerLibraryHandler("model-downloader-get-downloaded", async () => {
      return this.service.getDownloadedModels();
    });

    registerLibraryHandler("model-downloader-delete", async (_event, modelName: string) => {
      try {
        const deleted = await this.service.deleteModel(modelName);
        return { success: deleted };
      } catch (error) {
        console.error(`[ModelDownloader] Delete model error: ${modelName}`, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler("model-downloader-get-dir", () => {
      return this.service.getModelsDir();
    });

    registerLibraryHandler("model-downloader-get-size", async (_event, modelName: string) => {
      return this.service.getModelSize(modelName);
    });

    registerLibraryHandler("model-downloader-is-downloading", (_event, modelName: string) => {
      return this.service.isDownloading(modelName);
    });

    registerLibraryHandler("model-downloader-get-downloading", () => {
      return this.service.getDownloadingModels();
    });

    registerLibraryHandler("program-downloader-get-programs", async () => {
      try {
        const programs = await this.service.getPrograms();
        return { success: true, data: programs };
      } catch (error) {
        console.error("[ModelDownloader] Get programs error:", error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler("program-downloader-download", async (event, programName: string) => {
      try {
        console.log(`[ModelDownloader] Starting program download: ${programName}`);
        const result = await this.service.downloadProgram(programName, progress => {
          // 发送进度到渲染进程
          event.sender.send("program-download-progress", progress);
        });
        console.log(`[ModelDownloader] Program download completed:`, result);
        return result;
      } catch (error) {
        console.error(`[ModelDownloader] Program download error:`, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler(
      "program-downloader-is-downloaded",
      async (_event, programName: string) => {
        return this.service.isProgramDownloaded(programName);
      }
    );

    registerLibraryHandler(
      "program-downloader-get-executable-path",
      async (_event, programName: string) => {
        return this.service.getProgramExecutablePath(programName);
      }
    );

    registerLibraryHandler("program-downloader-get-installed-types", async () => {
      return this.service.getInstalledProgramTypes();
    });

    registerLibraryHandler("program-downloader-delete", async (_event, programName: string) => {
      try {
        const deleted = await this.service.deleteProgram(programName);
        return { success: deleted };
      } catch (error) {
        console.error(`[ModelDownloader] Delete program error: ${programName}`, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    registerLibraryHandler("program-downloader-get-dir", () => {
      return this.service.getProgramsDir();
    });
  }
}

export default new ModelDownloaderModule();

const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));
