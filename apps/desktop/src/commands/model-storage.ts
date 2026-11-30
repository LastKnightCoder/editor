import { modelStorageCommands } from "./contracts/model-storage";
import type {
  ModelStorageChange,
  ModelStorageKind,
  ModelStorageProgress,
} from "./contracts/model-storage";
import { withModule } from "./module-init";
import { on, off } from "@/electron";
import { currentCommandScope } from "@/services/command-context";
import type { LibraryFileScope } from "./contracts/library-storage";

export const readModelStorage = (
  kind: ModelStorageKind,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.read.call(kind, scope));
export const inspectModelStorage = (
  kind: ModelStorageKind,
  target: string,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.inspect.call(kind, target, scope));
export const changeModelStorage = (
  input: ModelStorageChange,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.change.call(input, scope));
export const openModelStorage = (
  kind: ModelStorageKind,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.open.call(kind, scope));
export const openRetainedModelStorage = (
  kind: ModelStorageKind,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.openRetained.call(kind, scope));
export const dismissRetainedModelStorage = (
  kind: ModelStorageKind,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.dismissRetained.call(kind, scope));
export const resetModelStorage = (
  kind: ModelStorageKind,
  mode: "use" | "move",
  id: string,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => modelStorageCommands.reset.call(kind, mode, id, scope));

export function onModelStorageProgress(callback: (progress: ModelStorageProgress) => void) {
  const handler = (_event: unknown, progress: ModelStorageProgress) => callback(progress);
  on("model-storage:progress", handler);
  return () => off("model-storage:progress", handler);
}

export function onModelStorageChanged(
  callback: (value: {
    kind: ModelStorageKind;
    directory: string;
    databaseName?: string;
    locationId?: string;
  }) => void
) {
  const handler = (
    _event: unknown,
    value: { kind: ModelStorageKind; directory: string; databaseName?: string; locationId?: string }
  ) => callback(value);
  on("model-storage:changed", handler);
  return () => off("model-storage:changed", handler);
}
