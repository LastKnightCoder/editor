import { modelStorageCommands } from "./contracts/model-storage";
import type {
  ModelStorageChange,
  ModelStorageKind,
  ModelStorageProgress,
} from "./contracts/model-storage";
import { withModule } from "./module-init";
import { on, off } from "@/electron";

export const readModelStorage = (kind: ModelStorageKind) =>
  withModule("setting", () => modelStorageCommands.read.call(kind));
export const inspectModelStorage = (kind: ModelStorageKind, target: string) =>
  withModule("setting", () => modelStorageCommands.inspect.call(kind, target));
export const changeModelStorage = (input: ModelStorageChange) =>
  withModule("setting", () => modelStorageCommands.change.call(input));
export const openModelStorage = (kind: ModelStorageKind) =>
  withModule("setting", () => modelStorageCommands.open.call(kind));
export const openRetainedModelStorage = (kind: ModelStorageKind) =>
  withModule("setting", () => modelStorageCommands.openRetained.call(kind));
export const dismissRetainedModelStorage = (kind: ModelStorageKind) =>
  withModule("setting", () => modelStorageCommands.dismissRetained.call(kind));

export function onModelStorageProgress(callback: (progress: ModelStorageProgress) => void) {
  const handler = (_event: unknown, progress: ModelStorageProgress) => callback(progress);
  on("model-storage:progress", handler);
  return () => off("model-storage:progress", handler);
}

export function onModelStorageChanged(
  callback: (value: { kind: ModelStorageKind; directory: string }) => void
) {
  const handler = (_event: unknown, value: { kind: ModelStorageKind; directory: string }) =>
    callback(value);
  on("model-storage:changed", handler);
  return () => off("model-storage:changed", handler);
}
