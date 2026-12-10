import { ipcMain, dialog, shell, BrowserWindow, type OpenDialogOptions } from "electron";
import { basename, parse, extname, join, resolve, dirname } from "node:path";
import { exec } from "node:child_process";
import { getFonts } from "font-list";
import { promises as fs } from "node:fs";
import PathUtil from "../utils/PathUtil";
import { Module } from "../types/module";
import crypto from "node:crypto";
import sharp from "sharp";
import { libraryExecution, libraryRegistry } from "../services/library-storage/host";
import { libraryRequestHandler } from "../services/library-storage/request";
import { containsPath } from "../services/library-storage/files";
import databaseModule from "./database";
import type { LegacyContentEditCache } from "@/commands/contracts/content-edit-cache";

class ResourceModule implements Module {
  name = "resource";

  async init() {
    ipcMain.handle("get-home-dir", async () => {
      return PathUtil.getHomeDir();
    });

    ipcMain.handle("get-user-data-dir", async () => {
      return PathUtil.getAppDir();
    });

    ipcMain.handle("get-app-dir", async () => {
      return PathUtil.getAppDir();
    });

    ipcMain.handle("show-in-folder", async (_, path) => {
      this.showInFolder(path);
    });

    ipcMain.handle("select-file", async (_, options) => {
      return this.selectFile(options);
    });

    ipcMain.handle("get-file-basename", async (_, filePath: string, noExtension?: boolean) => {
      return this.getFileBaseName(filePath, noExtension);
    });

    ipcMain.handle("get-file-extension", async (_, filePath: string) => {
      return extname(filePath);
    });

    ipcMain.handle("get-all-fonts", () => {
      return this.getAllFonts();
    });

    ipcMain.handle("generate-cache-key", async (_, url: string) => {
      return this.generateCacheKey(url);
    });

    // PDF缓存相关方法
    ipcMain.handle(
      "write-cache-file",
      libraryRequestHandler(async (_, filePath: string, data: unknown) => {
        return this.writeCacheFile(filePath, data);
      })
    );

    ipcMain.handle(
      "read-cache-file",
      libraryRequestHandler(async (_, filePath: string) => {
        return this.readCacheFile(filePath);
      })
    );

    ipcMain.handle(
      "cache-file-exists",
      libraryRequestHandler(async (_, filePath: string) => {
        return this.cacheFileExists(filePath);
      })
    );

    ipcMain.handle(
      "delete-cache-file",
      libraryRequestHandler(async (_, filePath: string) => {
        return this.deleteCacheFile(filePath);
      })
    );

    ipcMain.handle(
      "migrate-content-edit-caches",
      async (event, entries: LegacyContentEditCache[]) => {
        if (!Array.isArray(entries)) throw new Error("旧提案缓存无效");
        const window = BrowserWindow.fromWebContents(event.sender);
        for (const entry of entries) {
          if (
            !entry ||
            !/^content-edit\/proposals\/[A-Za-z\d_.-]+\.json$/.test(entry.proposalFilePath) ||
            !Array.isArray(entry.patches) ||
            !Array.isArray(entry.feedbackHistory) ||
            (entry.beforeMarkdown !== undefined && typeof entry.beforeMarkdown !== "string")
          )
            throw new Error("旧提案缓存无效");
          const name =
            entry.databaseName || (window && databaseModule.windowToDatabase.get(window.id));
          if (!name) throw new Error("旧提案所属资料库尚未确认，请打开原资料库后重试");
          const location = libraryRegistry.location(name);
          await libraryExecution.run(location.name, location.locationId, async () => {
            const cached = await this.readCacheFile(entry.proposalFilePath);
            if (!cached && (await this.cacheFileExists(entry.proposalFilePath))) {
              const backup = this.cachePath(
                `content-edit/discarded/${basename(entry.proposalFilePath)}.${crypto.randomUUID()}.json`
              );
              await fs.mkdir(dirname(backup), { recursive: true });
              await fs.copyFile(this.cachePath(entry.proposalFilePath), backup);
              console.warn("[content-edit-cache] 旧缓存不可读，已保留原文件", {
                databaseName: name,
                backup,
              });
            }
            const payload =
              cached && typeof cached === "object" ? (cached as Record<string, unknown>) : {};
            await this.writeCacheFile(entry.proposalFilePath, {
              ...payload,
              beforeMarkdown:
                typeof payload.beforeMarkdown === "string"
                  ? payload.beforeMarkdown
                  : entry.beforeMarkdown,
              patches: Array.isArray(payload.patches) ? payload.patches : entry.patches,
              feedbackHistory: Array.isArray(payload.feedbackHistory)
                ? payload.feedbackHistory
                : entry.feedbackHistory,
            });
          });
        }
      }
    );

    ipcMain.handle("compress-image", async (_, buffer: Uint8Array, mimeType: string) => {
      return this.compressImage(Buffer.from(buffer), mimeType);
    });

    ipcMain.handle("open-file-with-default-app", async (_, path: string) => {
      return shell.openPath(path);
    });
  }

  showInFolder(path: string) {
    // shell.openPath(path);
    if (process.platform === "darwin") {
      exec(`open -R ${path}`);
    } else if (process.platform === "win32") {
      exec(`explorer /select,${path}`);
    } else {
      exec(`xdg-open ${path}`);
    }
  }

  async selectFile(
    options: OpenDialogOptions = { properties: ["openFile"] }
  ): Promise<string[] | null> {
    const result = await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths;
  }

  getFileBaseName(filePath: string, noExtension?: boolean) {
    if (noExtension) {
      return parse(filePath).name;
    } else {
      return basename(filePath);
    }
  }

  getAllFonts() {
    return getFonts({
      disableQuoting: true,
    });
  }

  generateCacheKey(url: string) {
    return crypto.createHash("md5").update(url).digest("hex");
  }

  // 获取缓存目录路径
  private getCacheDir() {
    return join(libraryExecution.paths().location.root, "cache");
  }

  private cachePath(filePath: string): string {
    const root = this.getCacheDir(),
      filename = resolve(root, filePath);
    if (!filePath || filename === root || !containsPath(root, filename))
      throw new Error("缓存文件超出本库目录");
    return filename;
  }

  // 确保缓存目录存在
  private async ensureCacheDir() {
    const cacheDir = this.getCacheDir();
    try {
      await fs.access(cacheDir);
    } catch {
      await fs.mkdir(cacheDir, { recursive: true });
    }
    return cacheDir;
  }

  // 写入缓存文件
  async writeCacheFile(filePath: string, data: unknown): Promise<void> {
    try {
      await this.ensureCacheDir();
      const fullPath = this.cachePath(filePath);

      // 确保父目录存在
      const parentDir = join(fullPath, "..");
      await fs.mkdir(parentDir, { recursive: true });

      const temporary = `${fullPath}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify(data), "utf-8");
        await fs.rename(temporary, fullPath);
      } finally {
        await fs
          .rm(temporary, { force: true })
          .catch(error => console.warn("清理缓存临时文件失败:", error));
      }
    } catch (error) {
      console.error("写入缓存文件失败:", error);
      throw error;
    }
  }

  // 读取缓存文件
  async readCacheFile(filePath: string): Promise<unknown | null> {
    try {
      const fullPath = this.cachePath(filePath);
      const data = await fs.readFile(fullPath, "utf-8");
      return JSON.parse(data);
    } catch (error) {
      // 文件不存在或读取失败
      return null;
    }
  }

  // 检查缓存文件是否存在
  async cacheFileExists(filePath: string): Promise<boolean> {
    try {
      const fullPath = this.cachePath(filePath);
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  // 删除缓存文件
  async deleteCacheFile(filePath: string): Promise<void> {
    try {
      const fullPath = this.cachePath(filePath);
      await fs.unlink(fullPath);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
      console.warn("删除缓存文件失败:", error);
      throw error;
    }
  }

  // 压缩图片
  async compressImage(buffer: Buffer, mimeType: string): Promise<Buffer> {
    try {
      // 检查是否是支持的图片格式
      const supportedTypes = ["image/png", "image/jpeg", "image/jpg", "image/webp"];

      if (!supportedTypes.includes(mimeType.toLowerCase())) {
        return buffer;
      }

      // 使用 sharp 压缩图片为 webp 格式
      const compressedBuffer = await sharp(buffer).webp({ quality: 80 }).toBuffer();

      return compressedBuffer;
    } catch (error) {
      console.error("图片压缩失败:", error);
      // 压缩失败时返回原始 buffer
      return buffer;
    }
  }
}

export default new ResourceModule();
