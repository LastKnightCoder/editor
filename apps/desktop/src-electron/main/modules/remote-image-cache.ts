import { ipcMain } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import log from "electron-log";
import PathUtil from "../utils/PathUtil";
import { libraryExecution, libraryRemoteMap } from "../services/library-storage/host";
import { resourceContextForLocation } from "../services/library-storage/resource-context";
import { libraryRequestHandler } from "../services/library-storage/request";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));

interface RemoteImageCacheEntry {
  id: string;
  url: string;
  localPath: string;
  fileName: string;
  fileSize: number;
  title?: string;
  createdAt: string;
  lastAccessed: string;
}

interface RemoteImageCacheConfig {
  entries: Record<string, RemoteImageCacheEntry>;
}

const CACHE_FILE = "remote-image-cache.json";

const getCacheFilePath = () => path.join(libraryExecution.paths().location.root, CACHE_FILE);

const resolveLocalPath = (target: string) => {
  const location = libraryExecution.paths().location;
  return resolveLibraryResourcePath(target, {
    directory: location.root,
    home: PathUtil.getHomeDir(),
    locationId: location.locationId,
    historicalDirectories: location.historicalRoots,
  });
};

const keyOf = (url: string) => crypto.createHash("md5").update(url).digest("hex");

const readConfig = async (): Promise<RemoteImageCacheConfig> => {
  try {
    const text = await fs.readFile(getCacheFilePath(), "utf-8");
    const data = JSON.parse(text) as RemoteImageCacheConfig;
    return data.entries ? data : { entries: {} };
  } catch {
    return { entries: {} };
  }
};

const writeConfig = async (config: RemoteImageCacheConfig) => {
  const filePath = getCacheFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(config, null, 2), "utf-8");
};

const removeRemoteResourceMapping = (url: string, filename: string) =>
  libraryRemoteMap.forget(
    resourceContextForLocation(libraryExecution.paths().location),
    url,
    filename,
    () => {
      libraryExecution.paths();
    }
  );

const ensureEntry = async (entry: RemoteImageCacheEntry) => {
  try {
    entry.localPath = path.resolve(resolveLocalPath(entry.localPath));
    await fs.access(entry.localPath);
    return entry;
  } catch {
    return null;
  }
};

const init = async () => {
  registerLibraryHandler(
    "remote-image-cache:add",
    async (
      _event,
      { url, localPath, title }: { url: string; localPath: string; title?: string }
    ) => {
      if (!url || !localPath) {
        throw new Error("url and localPath are required");
      }
      const resolvedPath = resolveLocalPath(localPath);
      const stat = await fs.stat(resolvedPath);
      const config = await readConfig();
      const id = keyOf(url);
      const now = new Date().toISOString();
      const existing = config.entries[id];
      config.entries[id] = {
        id,
        url,
        localPath: resolvedPath,
        fileName: path.basename(resolvedPath),
        fileSize: stat.size,
        title: title || existing?.title || path.basename(resolvedPath),
        createdAt: existing?.createdAt ?? now,
        lastAccessed: now,
      };
      await writeConfig(config);
      return config.entries[id];
    }
  );

  registerLibraryHandler("remote-image-cache:list", async () => {
    const config = await readConfig();
    const result: RemoteImageCacheEntry[] = [];
    let changed = false;
    for (const entry of Object.values(config.entries)) {
      const ensured = await ensureEntry(entry);
      if (ensured) {
        result.push(ensured);
      } else {
        delete config.entries[entry.id];
        await removeRemoteResourceMapping(entry.url, entry.localPath);
        changed = true;
      }
    }
    if (changed) {
      await writeConfig(config);
    }
    return result.sort(
      (a, b) => new Date(b.lastAccessed).getTime() - new Date(a.lastAccessed).getTime()
    );
  });

  registerLibraryHandler("remote-image-cache:delete", async (_event, { id }: { id: string }) => {
    const config = await readConfig();
    const entry = config.entries[id];
    if (!entry) {
      return false;
    }
    try {
      await fs.unlink(resolveLocalPath(entry.localPath));
    } catch (error) {
      log.warn(
        "[RemoteImageCache] delete file failed",
        error instanceof Error ? error.message : error
      );
    }
    delete config.entries[id];
    await writeConfig(config);
    await removeRemoteResourceMapping(entry.url, entry.localPath);
    return true;
  });

  registerLibraryHandler("remote-image-cache:clear", async () => {
    const config = await readConfig();
    for (const entry of Object.values(config.entries)) {
      try {
        await fs.unlink(resolveLocalPath(entry.localPath));
      } catch (error) {
        log.warn(
          "[RemoteImageCache] clear unlink failed",
          error instanceof Error ? error.message : error
        );
      }
      await removeRemoteResourceMapping(entry.url, entry.localPath);
    }
    await writeConfig({ entries: {} });
  });
};

export default { init };
