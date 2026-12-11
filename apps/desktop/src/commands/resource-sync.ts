import { invoke } from "@/electron";
import type {
  ResourceSyncSnapshot,
  ISyncStatusFile,
  ResourceSyncOptions,
  LocalLargeScanResult,
  MissingResourceInfo,
  ResourceSyncPlan,
  LocalSkipDownloadItem,
} from "@/types";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";

const call = <T>(channel: string, ...args: unknown[]) =>
  bindDatabaseCommands({ invoke }, currentCommandScope()).invoke<T>(channel, ...args);

interface SyncResponse {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
  failedCount?: number;
}

export const startResourceSync = async (options: ResourceSyncOptions): Promise<SyncResponse> => {
  return call("resource-sync:start", options);
};

export const resumeResourceSync = async (options?: ResourceSyncOptions): Promise<SyncResponse> => {
  return call("resource-sync:resume", options);
};

export const retryFailedResourceSync = async (
  options?: ResourceSyncOptions,
  fileName?: string
): Promise<SyncResponse> => {
  return call("resource-sync:retry-failed", options, fileName);
};

export const cancelResourceSync = async (): Promise<SyncResponse> => {
  return call("resource-sync:cancel");
};

export const getResourceSyncSnapshot = (
  options: ResourceSyncOptions
): Promise<ResourceSyncSnapshot> => call("resource-sync:get-snapshot", options);

export const refreshResourceSyncStatuses = async (
  options?: ResourceSyncOptions
): Promise<ISyncStatusFile | null> => {
  return call("resource-sync:refresh", options);
};

export const scanLocalLargeResources = async (
  options: ResourceSyncOptions
): Promise<LocalLargeScanResult> => {
  return call("resource-sync:scan-local-large", options);
};

export const planResourceSync = async (options: ResourceSyncOptions): Promise<ResourceSyncPlan> => {
  return call("resource-sync:plan", options);
};

export const downloadSingleResourceFile = async (
  options: ResourceSyncOptions,
  fileName: string
): Promise<SyncResponse> => {
  return call("resource-sync:download-file", options, fileName);
};

export const listLocalSkipDownloads = async (): Promise<LocalSkipDownloadItem[]> => {
  return call("resource-sync:skip-downloads-list");
};

export const addLocalSkipDownloads = async (
  items: Array<{ fileName: string; fileSize?: number | null }>
): Promise<LocalSkipDownloadItem[]> => {
  return call("resource-sync:skip-downloads-add", items);
};

export const removeLocalSkipDownloads = async (
  fileNames: string[]
): Promise<LocalSkipDownloadItem[]> => {
  return call("resource-sync:skip-downloads-remove", fileNames);
};

export const inspectMissingResourceFile = async (
  options: ResourceSyncOptions | null,
  fileName: string
): Promise<MissingResourceInfo> => {
  return call("resource-sync:inspect-file", options, fileName);
};
