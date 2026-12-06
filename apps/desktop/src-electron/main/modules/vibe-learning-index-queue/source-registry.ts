import { promises as fs } from "node:fs";
import path from "node:path";
import log from "electron-log";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { isOnlineVideoSourceType } from "@/types/vibe-learning";
import { onlineVideoRef } from "@/types/online-video";
import { libraryExecution, libraryRegistry } from "../../services/library-storage/host";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";
import markitdownModule from "../markitdown";
import { getOnlineVideoCacheStatus } from "../online-video-cache";
import { buildSourceStableId, downloadRemoteFile } from "./media-download";
import { isMediaFile, isRemoteUrl } from "./utils";
import type { VibeLearningIndexQueue } from "./index";

export interface VLSourceConvertContext {
  manager: Pick<
    VibeLearningIndexQueue,
    | "processingStatus"
    | "emit"
    | "processNoteResource"
    | "processMaterialResource"
    | "processOnlineVideo"
    | "processMediaResource"
    | "getImageDescriptionConfig"
  >;
  resourceId: number;
  resourceName: string;
  originalPath: string;
  mainDbName: string;
  sourceType: string | null | undefined;
  sourceMetaInfo: string | null | undefined;
}

export interface VLSourceMissingStatusResource {
  id: number;
  markdownPath: string | null;
  sourceType?: string | null;
  sourceMetaInfo?: string | null;
}

export interface VLSourceHandler {
  readonly id: string;
  matches(sourceType: string | null | undefined, sourceMetaInfo?: string | null): boolean;
  /** 升级索引时是否需要完整重新导出正文（如关联笔记 / 材料快照） */
  readonly forceFullOnUpgrade?: boolean;
  resolveMissingMarkdownStatus?(
    resource: VLSourceMissingStatusResource,
    mainDbName: string
  ): Promise<string | null>;
  convert(ctx: VLSourceConvertContext): Promise<string>;
}

/** 从本地路径或带 query/hash 的远程 URL 中可靠提取文件名，供格式分发使用 */
function extractFileName(originalPath: string, localFilePath: string): string {
  if (isRemoteUrl(originalPath)) {
    try {
      const base = path.posix.basename(new URL(originalPath).pathname);
      if (base && base !== "/") return base;
    } catch {
      // 回落本地临时文件名
    }
  }
  const base = path.basename(localFilePath || originalPath);
  return base || "file";
}

const noteSourceHandler: VLSourceHandler = {
  id: "note",
  forceFullOnUpgrade: true,
  matches: (sourceType, sourceMetaInfo) => sourceType === "note" && Boolean(sourceMetaInfo),
  convert: ctx =>
    ctx.manager.processNoteResource(ctx.resourceId, ctx.sourceMetaInfo as string, ctx.mainDbName),
};

const materialSourceHandler: VLSourceHandler = {
  id: "material",
  forceFullOnUpgrade: true,
  matches: (sourceType, sourceMetaInfo) => sourceType === "material" && Boolean(sourceMetaInfo),
  convert: ctx =>
    ctx.manager.processMaterialResource(
      ctx.resourceId,
      ctx.sourceMetaInfo as string,
      ctx.mainDbName
    ),
};

const onlineVideoSourceHandler: VLSourceHandler = {
  id: "online-video",
  matches: (sourceType, sourceMetaInfo) =>
    Boolean(sourceType && isOnlineVideoSourceType(sourceType) && sourceMetaInfo),
  resolveMissingMarkdownStatus: async (resource, mainDbName) => {
    if (!resource.sourceType || !resource.sourceMetaInfo || resource.markdownPath) return null;
    const { sourceType, sourceMetaInfo } = resource;
    const cached = await Promise.resolve()
      .then(() => {
        const location = libraryRegistry.location(mainDbName);
        return libraryExecution.run(location.name, location.locationId, () =>
          getOnlineVideoCacheStatus({
            providerId: sourceType,
            ref: onlineVideoRef(JSON.parse(sourceMetaInfo) as Record<string, unknown>),
          })
        );
      })
      .catch(error => {
        log.warn(
          `[VibeLearningIndexQueue] Failed to check online video cache for resource ${resource.id}: ${error}`
        );
        return null;
      });
    return cached ? null : "need_download";
  },
  convert: ctx =>
    ctx.manager.processOnlineVideo(
      ctx.resourceId,
      ctx.sourceType as string,
      ctx.sourceMetaInfo as string,
      ctx.resourceName,
      ctx.mainDbName,
      ctx.originalPath
    ),
};

const fileOrRemoteSourceHandler: VLSourceHandler = {
  id: "file-or-remote",
  matches: () => true,
  convert: async ctx => {
    const { manager, resourceId, resourceName, originalPath, mainDbName } = ctx;
    log.info(`[VibeLearningIndexQueue] Converting resource ${resourceId}`);

    let localFilePath = originalPath;
    let needCleanup = false;

    if (isRemoteUrl(originalPath)) {
      manager.processingStatus.set(resourceId, "downloading");
      manager.emit("status-change", resourceId, "downloading");
      log.info(`[VibeLearningIndexQueue] Downloading remote file: ${originalPath}`);
      localFilePath = await downloadRemoteFile(originalPath);
      needCleanup = true;
      log.info(`[VibeLearningIndexQueue] Downloaded to: ${localFilePath}`);
    } else {
      localFilePath = resolveLibraryResourcePath(
        localFilePath,
        resourceContextForLocation(libraryRegistry.location(mainDbName))
      );
    }

    try {
      if (isMediaFile(localFilePath)) {
        const sourceStableId = await buildSourceStableId(originalPath, localFilePath);
        return await manager.processMediaResource(
          localFilePath,
          resourceId,
          resourceName,
          mainDbName,
          sourceStableId
        );
      }

      manager.processingStatus.set(resourceId, "converting");
      manager.emit("status-change", resourceId, "converting");
      const imageDescConfig = await manager.getImageDescriptionConfig();
      const result = await markitdownModule.convertFile({
        filePath: localFilePath,
        fileName: extractFileName(originalPath, localFilePath),
        imageLlm: imageDescConfig,
      });
      if (!result.success || !result.textContent) {
        throw new Error(result.error || "Conversion failed");
      }
      return result.textContent;
    } finally {
      if (needCleanup) {
        try {
          await fs.unlink(localFilePath);
          log.info(`[VibeLearningIndexQueue] Cleaned up temp file: ${localFilePath}`);
        } catch (error) {
          log.warn(`[VibeLearningIndexQueue] Failed to cleanup temp file: ${error}`);
        }
      }
    }
  },
};

const SOURCE_HANDLERS: readonly VLSourceHandler[] = [
  noteSourceHandler,
  materialSourceHandler,
  onlineVideoSourceHandler,
  fileOrRemoteSourceHandler,
];

export function resolveSourceHandler(
  sourceType: string | null | undefined,
  sourceMetaInfo?: string | null
): VLSourceHandler {
  return (
    SOURCE_HANDLERS.find(handler => handler.matches(sourceType, sourceMetaInfo)) ??
    fileOrRemoteSourceHandler
  );
}

export function shouldForceFullOnUpgrade(sourceType: string | null | undefined): boolean {
  // 升级判定时只拿得到 sourceType（可能无 meta），显式按类型检查
  return sourceType === "note" || sourceType === "material";
}

export async function resolveMissingMarkdownStatus(
  resource: VLSourceMissingStatusResource,
  mainDbName: string
): Promise<string | null> {
  const handler = resolveSourceHandler(resource.sourceType, resource.sourceMetaInfo);
  if (!handler.resolveMissingMarkdownStatus) return null;
  return handler.resolveMissingMarkdownStatus(resource, mainDbName);
}

export function convertResourceToMarkdown(ctx: VLSourceConvertContext): Promise<string> {
  return resolveSourceHandler(ctx.sourceType, ctx.sourceMetaInfo).convert(ctx);
}
