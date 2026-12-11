import type {
  LargeFileCandidate,
  MissingResourceInfo,
  ResourceSyncPlan,
} from "@tau/shared/sync-large-files";

export type { LargeFileCandidate, MissingResourceInfo, ResourceSyncPlan };

export enum ResourceSyncStatus {
  Pending = "pending",
  Syncing = "syncing",
  Synced = "synced",
  Error = "error",
}

export type ResourceFileType = "image" | "video" | "audio" | "pdf" | "attachment";

export interface IFileSyncStatus {
  syncStatus: ResourceSyncStatus;
  syncDirection: "upload" | "download" | null;
  fileSize: number | null;
  lastSyncTime: number | null;
  errorMessage: string | null;
  retryCount: number;
}

export interface ISyncStatusFile {
  provider: ResourceSyncProvider;
  config: Record<string, string>;
  lastSyncTime: number | null;
  files: Record<string, IFileSyncStatus>;
  issues?: ResourceSyncIssue[];
}

export interface ResourceSyncIssue {
  resource: string;
  message: string;
}

export interface IResourceSyncProgress {
  totalFiles: number;
  processedFiles: number;
  currentFile: string | null;
  status: "idle" | "checking" | "scanning" | "syncing" | "completed" | "error" | "cancelled";
  uploadCount: number;
  downloadCount: number;
  skippedCount: number;
  errorCount: number;
  startTime: number | null;
  message?: string;
}

export interface ResourceSyncSnapshot {
  progress: IResourceSyncProgress;
  statusFile: ISyncStatusFile | null;
}

export interface IRateLimitConfig {
  maxConcurrent: number;
  requestsPerSecond: number;
  retryCount: number;
  retryDelayMs: number;
  retryBackoffMultiplier: number;
}

export type ResourceSyncProvider = "plugin";

interface BaseResourceSyncOptions {
  provider: ResourceSyncProvider;
  rateLimit?: Partial<IRateLimitConfig>;
  /** 单文件大文件提醒阈值（MB）；0 表示不限，缺省 50 */
  largeFileThresholdMB?: number;
  /** 本轮经用户确认放行的大文件名列表 */
  approvedLargeFiles?: string[];
}

export interface LocalSkipDownloadItem {
  fileName: string;
  fileSize?: number | null;
  updatedAt: number;
}

export interface LocalLargeScanResult {
  thresholdMB: number;
  normalUploadCount: number;
  normalTotalBytes: number;
  largePending: LargeFileCandidate[];
}

export type ResourceSyncOptions = BaseResourceSyncOptions & {
  provider: "plugin";
  pluginId: string;
  config: unknown;
};

export const RATE_LIMIT_CONFIGS: Record<string, IRateLimitConfig> = {
  plugin: {
    maxConcurrent: 5,
    requestsPerSecond: 50,
    retryCount: 3,
    retryDelayMs: 1000,
    retryBackoffMultiplier: 2,
  },
};

export interface IResourceSyncBlacklistItem {
  id: number;
  fileName: string;
  createTime: number;
  updateTime: number;
}
