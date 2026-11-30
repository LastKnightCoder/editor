import type {
  LibraryLocation,
  LibraryMoveSnapshot,
  LibraryMoveState,
} from "@/commands/contracts/library-storage";

export const libraryDisplayName = (name: string) => name.replace(/\.db$/i, "");

/** 九个内部阶段合并成用户能理解的四步：检查、复制校验、整理、切换。 */
const STEP_OF: Record<LibraryMoveState["phase"], number> = {
  checking: 0,
  copying: 1,
  copied: 1,
  adapting: 2,
  ready: 2,
  published: 3,
  restarting: 3,
  committed: 3,
  complete: 3,
};
export const MOVE_STEP_COUNT = 4;
export const moveStep = (phase: LibraryMoveState["phase"]) => STEP_OF[phase];
/** 进入第四步即已改用新位置，中断后也继续使用新位置。 */
export const moveSwitched = (phase: LibraryMoveState["phase"]) => STEP_OF[phase] === 3;

export type MoveOutcome = "running" | "done" | "notSwitched" | "switched";
export function moveOutcome(state: LibraryMoveState): MoveOutcome {
  if (state.status === "queued" || state.status === "running") return "running";
  if (state.status === "complete") return "done";
  return state.locationChanged ? "switched" : "notSwitched";
}

export const lastMoveOf = (snapshot: LibraryMoveSnapshot | undefined, name: string) =>
  snapshot?.operations.filter(item => item.request.name === name).at(-1);

/** 同一数据库历次迁移在原位置保留下来的文件。 */
export const retainedFilesOf = (snapshot: LibraryMoveSnapshot | undefined, name: string) => [
  ...new Set(
    snapshot?.operations
      .filter(item => item.request.name === name)
      .flatMap(item => [...item.retainedSource, ...item.retainedCandidates]) ?? []
  ),
];

const separatorOf = (value: string) => (value.includes("\\") ? "\\" : "/");

/** 用户只选放在哪里，最终文件夹是「位置 / 数据库名」。 */
export function joinDirectory(parent: string, name: string): string {
  return parent.replace(/[\/]+$/, "") + separatorOf(parent) + name;
}

const comparable = (value: string) => {
  const normalized = value.replace(/[\/]+/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
};
/** 两个文件夹相同或互相包含。最终判断仍以主进程的真实路径为准。 */
export function overlapsDirectory(a: string, b: string): boolean {
  const left = comparable(a);
  const right = comparable(b);
  return left === right || left.startsWith(right + "/") || right.startsWith(left + "/");
}

/** 界面上展示的数据库位置：早期版本是单个文件，展示文件本身。 */
export const locationPath = (location: LibraryLocation) =>
  location.layout === "legacy" ? joinDirectory(location.root, location.name) : location.root;

/** 所选最终文件夹的上一层，即用户选择的「放在哪里」。 */
export function parentDirectory(value: string): string {
  const trimmed = value.replace(/[\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (index < 0) return trimmed;
  const parent = trimmed.slice(0, index);
  return /^[a-z]:$/i.test(parent) || !parent ? trimmed.slice(0, index + 1) : parent;
}

export function formatBytes(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return gb.toFixed(1) + " GB";
  return Math.max(1, Math.round(bytes / 1024 ** 2)) + " MB";
}
