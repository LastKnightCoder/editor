import type { ModelStorageKind } from "./model-storage";
import { command } from "@tau/rpc";
import type { LibraryResourceContext } from "@tau/shared/resource-path";

export type LibraryLayout = "legacy" | "directory";

export interface LibraryLocation {
  id: string;
  name: string;
  root: string;
  layout: LibraryLayout;
  locationId: string;
  sourceId?: string;
  historicalRoots: string[];
  modelDirectories: Partial<Record<ModelStorageKind, string>>;
  operationId?: string;
  syncInstallId?: string;
  detached?: boolean;
}

export interface LibraryRegistrySnapshot {
  version: 1;
  revision: number;
  libraries: LibraryLocation[];
}

export interface LibraryCatalogSnapshot extends LibraryRegistrySnapshot {
  defaultParent: string;
}

export interface CreateLibraryRequest {
  id: string;
  name: string;
  parent: string;
  /** 文件已不在的旧库：新库登记成功时从列表移除这条，名称可以沿用。 */
  replaces?: { name: string; locationId: string };
}

export interface CreatedLibrary {
  location: LibraryLocation;
  retainedCandidates: string[];
}

export interface MoveLibraryRequest {
  id: string;
  name: string;
  locationId: string;
  target: string;
  recoveryCacheFiles?: string[];
}
export const libraryMovePhases = [
  "checking",
  "copying",
  "copied",
  "adapting",
  "ready",
  "published",
  "restarting",
  "committed",
  "complete",
] as const;
/** 迁移中正在做的具体工作；total 为 0 表示总量未知。只用于显示，不参与续跑。 */
export interface LibraryMoveActivity {
  kind: "scan" | "copy" | "verify" | "state" | "models" | "runtimes" | "paths" | "finish";
  doneBytes: number;
  totalBytes: number;
}
export interface LibraryMoveState {
  request: MoveLibraryRequest;
  sourceRoot: string;
  status: "queued" | "running" | "failed" | "complete";
  phase: (typeof libraryMovePhases)[number];
  copiedBytes: number;
  totalBytes: number;
  locationChanged: boolean;
  error?: string;
  errorCode?: LibraryStorageErrorCode;
  /** 上次启动执行到一半被中断，本次从记录的步骤继续。 */
  interrupted?: boolean;
  activity?: LibraryMoveActivity;
  retainedSource: string[];
  retainedCandidates: string[];
}
export interface LibraryMoveSnapshot {
  blocking: boolean;
  operations: LibraryMoveState[];
}

export interface LibraryFileContext extends LibraryResourceContext {
  databaseName: string;
  connectionId: string;
}
export interface LibraryFileScope {
  databaseName?: string;
  connectionId?: string;
  locationId?: string;
}

export const libraryStorageCommands = {
  read: command<[], LibraryCatalogSnapshot>("library-storage:read"),
  create: command<[CreateLibraryRequest], CreatedLibrary>("library-storage:create"),
  open: command<[string], LibraryLocation>("library-storage:open"),
  relocate: command<[string, string, string], LibraryLocation>("library-storage:relocate"),
  detach: command<[string, string], void>("library-storage:detach"),
  moves: command<[], LibraryMoveSnapshot>("library-storage:moves"),
  move: command<[MoveLibraryRequest], void>("library-storage:move"),
  context: command<[LibraryFileScope?], LibraryFileContext>("library-storage:context"),
  remoteCached: command<[string, LibraryFileScope?], string | null>(
    "library-storage:remote-cached"
  ),
  rememberRemote: command<[string, string, LibraryFileScope?], void>(
    "library-storage:remember-remote"
  ),
};

export interface LibraryPaths {
  location: LibraryLocation;
  database: string;
  resources: string;
  remoteResources: string;
  sessions: string;
  index: string;
  localContent: string;
  collaboration: string;
  whiteboard: string;
  memory: string;
}

export interface LibraryDirectoryMarker {
  format: "tau-library";
  version: 1;
  id: string;
  name: string;
  sourceId?: string;
}

export type LibraryStorageErrorCode =
  | "invalid-name"
  | "invalid-path"
  | "invalid-registry"
  | "not-registered"
  | "stale-location"
  | "identity-mismatch"
  | "conflict"
  | "unavailable"
  | "busy"
  | "no-space"
  | "source-changed"
  | "io";

/** 命令错误跨 IPC 只剩文案，错误码以此前缀附在文案开头。 */
export const LIBRARY_STORAGE_ERROR_PREFIX = "LIBRARY_STORAGE";
