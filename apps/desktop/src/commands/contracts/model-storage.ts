import { command } from "@tau/rpc";
import type { LibraryFileScope } from "./library-storage";

export type ModelStorageKind = "transcription" | "embedding";
export type ModelStorageErrorCode =
  | "busy"
  | "invalid-path"
  | "unavailable"
  | "conflict"
  | "source-changed"
  | "no-space"
  | "io";

export interface ModelStorageProgress {
  databaseName?: string;
  locationId?: string;
  id: string;
  kind: ModelStorageKind;
  phase: "checking" | "copying" | "verifying" | "switching" | "cleaning";
  copiedBytes: number;
  totalBytes: number;
}

export interface ModelStorageSnapshot {
  followsLibrary?: boolean;
  kind: ModelStorageKind;
  directory: string;
  available: boolean;
  models: string[];
  busy: boolean;
  operation: ModelStorageProgress | null;
  /** 已识别模型的总字节数；无法统计时为 null。 */
  totalBytes: number | null;
  /** 目录所在磁盘的剩余字节数；无法读取时为 null。 */
  freeBytes: number | null;
  /** 以前迁移后未能清理、仍留在原位置的模型文件夹。 */
  retainedDirectories: string[];
}

export interface ModelStorageInspection {
  directory: string;
  target: string;
  models: string[];
  sourceModels: string[];
  sourceError?: string;
  totalBytes: number;
  /** 迁移需要实际复制的字节数（不含新目录里已有的同名模型）。 */
  copyBytes: number;
  /** 新目录所在磁盘的剩余字节数；无法读取时为 null。 */
  targetFreeBytes: number | null;
  /** 新目录里已有同名文件夹、但不是可识别完整模型的名称。 */
  conflicts: string[];
  /** 选中的是单个模型自己的文件夹时，建议改选的上一级目录。 */
  parentSuggestion?: string;
}

export interface ModelStorageChange {
  id: string;
  kind: ModelStorageKind;
  directory: string;
  target: string;
  mode: "use" | "move";
}

export type ModelStorageResult<T> =
  | { success: true; data: T }
  | { success: false; code: ModelStorageErrorCode; error: string };

export interface ModelStorageApplied {
  directory: string;
  retainedDirectories: string[];
}

export const modelStorageCommands = {
  read: command<[ModelStorageKind, LibraryFileScope?], ModelStorageResult<ModelStorageSnapshot>>(
    "model-storage:read"
  ),
  inspect: command<
    [ModelStorageKind, string, LibraryFileScope?],
    ModelStorageResult<ModelStorageInspection>
  >("model-storage:inspect"),
  change: command<[ModelStorageChange, LibraryFileScope?], ModelStorageResult<ModelStorageApplied>>(
    "model-storage:change"
  ),
  open: command<[ModelStorageKind, LibraryFileScope?], ModelStorageResult<null>>(
    "model-storage:open"
  ),
  openRetained: command<[ModelStorageKind, LibraryFileScope?], ModelStorageResult<null>>(
    "model-storage:open-retained"
  ),
  dismissRetained: command<[ModelStorageKind, LibraryFileScope?], ModelStorageResult<null>>(
    "model-storage:dismiss-retained"
  ),
  reset: command<
    [ModelStorageKind, "use" | "move", string, LibraryFileScope?],
    ModelStorageResult<ModelStorageApplied>
  >("model-storage:reset"),
};
