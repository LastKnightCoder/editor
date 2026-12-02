import type {
  ModelStorageInspection,
  ModelStorageKind,
  ModelStorageProgress,
} from "@/commands/contracts/model-storage";
import { modelStorageText as t } from "./model-storage.i18n";

export type ModelStoragePhase = ModelStorageProgress["phase"];
export type ModelStorageMode = "use" | "move";
export type StorageFailure = { code: string; detail: string };

const MOVE_PHASES: ModelStoragePhase[] = [
  "checking",
  "copying",
  "verifying",
  "switching",
  "cleaning",
];
const USE_PHASES: ModelStoragePhase[] = ["checking", "switching"];
export function formatBytes(bytes: number) {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return gb.toFixed(1) + " GB";
  return Math.max(1, Math.round(bytes / 1024 ** 2)) + " MB";
}

export const phasesOf = (inspection: ModelStorageInspection, mode: ModelStorageMode) =>
  mode === "move" && inspection.sourceModels.length ? MOVE_PHASES : USE_PHASES;

/** 阶段在列表里的位置；「直接使用」不展示的清理阶段归入最后一步。 */
export function phaseIndex(phases: ModelStoragePhase[], phase: ModelStoragePhase | undefined) {
  if (!phase) return 0;
  const index = phases.indexOf(phase);
  return index < 0 ? phases.length - 1 : index;
}

/** 总进度：复制与校验按字节推进，其余阶段取固定刻度。 */
export function overallPercent(progress: ModelStorageProgress | null) {
  if (!progress) return 0;
  const ratio = progress.totalBytes ? Math.min(1, progress.copiedBytes / progress.totalBytes) : 1;
  switch (progress.phase) {
    case "checking":
      return 3;
    case "copying":
      return 6 + ratio * 74;
    case "verifying":
      return 80 + ratio * 12;
    case "switching":
      return 94;
    case "cleaning":
      return 98;
  }
}

/** 新位置已有全部当前模型时默认直接使用，否则默认把现有模型搬过去。 */
export function defaultMode(inspection: ModelStorageInspection, currentModel?: string) {
  if (!inspection.sourceModels.length) return "use";
  if (inspection.models.length && (!currentModel || inspection.models.includes(currentModel)))
    return "use";
  return "move";
}

export function moveBlocker(inspection: ModelStorageInspection) {
  const conflicts = inspection.conflicts.filter(name => inspection.sourceModels.includes(name));
  if (conflicts.length) return { kind: "conflict" as const, names: conflicts };
  if (inspection.targetFreeBytes !== null && inspection.copyBytes > inspection.targetFreeBytes)
    return { kind: "no-space" as const, free: inspection.targetFreeBytes };
  return null;
}

const ERROR_TEXT: Record<string, Parameters<typeof t>[0]> = {
  busy: "error.busy",
  "invalid-path": "error.invalidPath",
  unavailable: "error.unavailable",
  conflict: "error.conflict",
  "source-changed": "error.changed",
  "no-space": "error.noSpace",
};
export const errorText = (failure: StorageFailure) => t(ERROR_TEXT[failure.code] ?? "error.io");
export const nounOf = (kind: ModelStorageKind) => t(`kind.${kind}.noun`);

export function phaseText(progress: ModelStorageProgress | null) {
  const phase = progress?.phase ?? "checking";
  if (phase === "copying" && progress)
    return t("progress.copying", {
      copied: formatBytes(progress.copiedBytes),
      total: formatBytes(progress.totalBytes),
    });
  return t(`progress.${phase}`);
}
