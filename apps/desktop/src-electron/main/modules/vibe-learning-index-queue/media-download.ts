import { promises as fs } from "fs";
import { join } from "node:path";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import crypto from "node:crypto";
import fetch from "node-fetch";
import { libraryExecution } from "../../services/library-storage/host";
import { toLibraryResourceReference } from "@tau/shared/resource-path";
import { containsPath } from "../../services/library-storage/files";
import { isRemoteUrl, getExtFromUrl } from "./utils";

export async function buildSourceStableId(
  originalPath: string,
  localFilePath: string
): Promise<string> {
  const root = libraryExecution.paths().location.root;
  if (isRemoteUrl(originalPath)) {
    return `remote:${originalPath}`;
  }

  try {
    const realPath = await fs.realpath(localFilePath);
    return `local:${containsPath(root, realPath) ? toLibraryResourceReference(realPath, root) : realPath}`;
  } catch {
    return `local:${containsPath(root, localFilePath) ? toLibraryResourceReference(localFilePath, root) : localFilePath}`;
  }
}

export async function downloadRemoteFile(url: string): Promise<string> {
  const ext = getExtFromUrl(url) || ".tmp";
  const tempDir = join(libraryExecution.paths().location.root, "vibe-learning-temp");
  const tempPath = join(tempDir, `${crypto.randomUUID()}${ext}`);

  // 确保目录存在
  await fs.mkdir(tempDir, { recursive: true });

  // 下载文件
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });

  if (!response.ok) {
    throw new Error(`Download failed: HTTP ${response.status}`);
  }

  if (!response.body) {
    throw new Error("Download failed: No response body");
  }

  // 写入文件
  const file = await fs.open(tempPath, "wx", 0o600);
  try {
    const fileStream = createWriteStream(tempPath, { fd: file.fd, autoClose: false });
    await pipeline(response.body, fileStream);
    await file.sync();
  } catch (error) {
    await file.close();
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
  await file.close();

  return tempPath;
}
