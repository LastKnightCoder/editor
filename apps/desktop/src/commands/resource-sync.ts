import { invoke } from "@/electron";
import type { ResourceSyncSnapshot, ISyncStatusFile, ResourceSyncOptions } from "@/types";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";

const call = <T>(channel: string, ...args: unknown[]) =>
  bindDatabaseCommands({ invoke }, currentCommandScope()).invoke<T>(channel, ...args);

interface SyncResponse {
  ok: boolean;
  cancelled?: boolean;
  message?: string;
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
