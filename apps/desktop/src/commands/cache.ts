import { invoke } from "@/electron";
import type { LegacyContentEditCache } from "./contracts/content-edit-cache";
import {
  bindDatabaseCommands,
  currentCommandScope,
  type CommandScope,
} from "@/services/command-context";

const request = <T>(channel: string, args: unknown[], scope: CommandScope | undefined) =>
  bindDatabaseCommands({ call: () => invoke<T>(channel, ...args) }, scope).call();

/**
 * 写入缓存文件
 */
export const writeCacheFile = async (
  filePath: string,
  data: unknown,
  scope = currentCommandScope()
): Promise<void> => {
  return request("write-cache-file", [filePath, data], scope);
};

/**
 * 读取缓存文件
 */
export const readCacheFile = async (
  filePath: string,
  scope = currentCommandScope()
): Promise<unknown | null> => {
  return request("read-cache-file", [filePath], scope);
};

/**
 * 检查缓存文件是否存在
 */
export const cacheFileExists = async (
  filePath: string,
  scope = currentCommandScope()
): Promise<boolean> => {
  return request("cache-file-exists", [filePath], scope);
};

export const deleteCacheFile = async (filePath: string, scope = currentCommandScope()) =>
  request<void>("delete-cache-file", [filePath], scope);

/** 旧索引跨资料库迁移，不改变窗口当前连接。 */
export const migrateContentEditCaches = (entries: LegacyContentEditCache[]) =>
  invoke<void>("migrate-content-edit-caches", entries);
