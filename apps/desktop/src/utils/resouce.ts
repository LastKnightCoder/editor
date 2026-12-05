import { getFileBaseName, desktopFetch, generateCacheKey } from "@/commands";
import { captureLibraryFiles } from "@/services/library-files";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import * as fileCommands from "@/commands/file";
import { bindDatabaseCommands } from "@/services/command-context";
import { resolveLibraryResourcePath, toLibraryResourceReference } from "@tau/shared/resource-path";
import { extractAttachmentExtension } from "@tau/shared/file-attachment";
import { getRemoteResourceMapping, rememberRemoteResource } from "@/commands/library-storage";
import { v4 as uuid } from "uuid";
import { isLocalMediaPath, resolveLocalMediaPath } from "./localMediaPath";
import { writeBlobToLocalFile } from "@/services/chunkedSync";

const REMOTE_RESOURCE_PATH = "remote-resources";
const LOCAL_RESOURCE_PATH = "resources";

const getFileExtension = async (url: string): Promise<string> => {
  let pathname = url;
  try {
    const urlObj = new URL(url);
    pathname = urlObj.pathname;
  } catch (e) {
    // ignore parse error, treat as plain path
  }

  const normalized = pathname.replace(/\\/g, "/");
  const lastSegment = normalized.split("/").pop() || normalized;
  const dotIndex = lastSegment.lastIndexOf(".");
  if (dotIndex === -1 || dotIndex === lastSegment.length - 1) {
    return "";
  }
  return lastSegment.slice(dotIndex + 1);
};

/** 查询远程资源的本地缓存路径，未缓存或缓存文件已丢失返回 null（不触发下载） */
export const getCachedRemoteResource = async (
  url: string,
  input?: LibraryFileContext
): Promise<string | null> => {
  const context = input ?? (await captureLibraryFiles()).context;
  return bindDatabaseCommands({ getRemoteResourceMapping }, context).getRemoteResourceMapping(url);
};

export const remoteResourceToLocal = async (
  url: string,
  fileName?: string,
  input?: LibraryFileContext
) => {
  if (isLocalMediaPath(url.trim())) return resolveLocalMediaPath(url, input);
  const context = input ?? (await captureLibraryFiles()).context;
  const resolved = resolveLibraryResourcePath(url, context);
  if (isLocalMediaPath(resolved)) return resolveLocalMediaPath(resolved, context);
  const { pathExists, createDir, readBinaryFile, writeBinaryFile } = bindDatabaseCommands(
    fileCommands,
    context
  );
  if (!fileName) {
    fileName = await getFileBaseName(url);
    // 微信公众号图片，需要特殊处理
    if (url.includes("mmbiz.qpic.cn")) {
      try {
        const urlObj = new URL(url);
        const pathname = urlObj.pathname;
        const [, format, name] = pathname.split("/");
        const [, type] = format.split("_");
        fileName = `${name}.${type}`;
      } catch (e) {
        console.error(e);
      }
    }
  }

  const fileExtension = extractAttachmentExtension(fileName).toLowerCase();
  const cached = await getCachedRemoteResource(url, context);
  if (cached) {
    if (!fileExtension || (await getFileExtension(cached)).toLowerCase() === fileExtension) {
      return cached;
    }
    // 保留旧缓存供已有消费者使用，新路径补齐默认应用识别所需的扩展名。
    const namedCache = `${cached}.${fileExtension}`;
    if (!(await pathExists(namedCache))) {
      await writeBinaryFile(namedCache, await readBinaryFile(cached));
    }
    await bindDatabaseCommands({ rememberRemoteResource }, context).rememberRemoteResource(
      url,
      namedCache
    );
    return namedCache;
  }
  const sep = await bindDatabaseCommands(fileCommands, context).getSep();
  const configDirPath = context.directory;

  const resourceDirPath = configDirPath + sep + REMOTE_RESOURCE_PATH;
  if (!(await pathExists(resourceDirPath))) {
    await createDir(resourceDirPath);
  }

  const response = await desktopFetch(url, {
    method: "GET",
    // 微信公众号图片需要来源头。
    headers: url.startsWith("https://mmbiz.qpic.cn")
      ? {
          Origin: "https://mp.weixin.qq.com",
          Referer: "https://mp.weixin.qq.com/",
        }
      : undefined,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`资源下载失败: ${response.status}`);
  }
  const remoteContent = await response.arrayBuffer();

  const ext = fileExtension || (await getFileExtension(url));
  const cacheKey = await generateCacheKey(url);
  const resourcePath = resourceDirPath + sep + cacheKey + (ext ? "." + ext : "");
  await writeBinaryFile(resourcePath, new Uint8Array(remoteContent));
  await bindDatabaseCommands({ rememberRemoteResource }, context).rememberRemoteResource(
    url,
    resourcePath
  );
  return resourcePath;
};

export const copyFileToLocal = async (
  file: File,
  fileName = file.name,
  input?: LibraryFileContext
) => {
  const captured = input
    ? { context: input, commands: bindDatabaseCommands(fileCommands, input) }
    : await captureLibraryFiles();
  const {
    context,
    commands: { getSep, createDir, pathExists },
  } = captured;
  const editorPath = context.directory;
  const sep = await getSep();
  const resourceDirPath = editorPath + sep + LOCAL_RESOURCE_PATH;
  if (!(await pathExists(resourceDirPath))) {
    await createDir(resourceDirPath);
  }
  const cacheKey = uuid();
  const ext = await getFileExtension(fileName);
  const resourcePath = resourceDirPath + sep + cacheKey + (ext ? "." + ext : "");
  await writeBlobToLocalFile(resourcePath, file, context);
  return toLibraryResourceReference(resourcePath, context.directory);
};
