import { libraryStorageCommands } from "./contracts/library-storage";
import type { CreateLibraryRequest, MoveLibraryRequest } from "./contracts/library-storage";
import { withModule } from "./module-init";
import { currentCommandScope } from "@/services/command-context";
import type { LibraryFileScope } from "./contracts/library-storage";

export const readLibraryCatalog = () =>
  withModule("setting", () => libraryStorageCommands.read.call());
export const createLibrary = (request: CreateLibraryRequest) =>
  withModule("setting", () => libraryStorageCommands.create.call(request));
export const openLibraryDirectory = (directory: string) =>
  withModule("setting", () => libraryStorageCommands.open.call(directory));
export const relocateLibraryDirectory = (name: string, locationId: string, directory: string) =>
  withModule("setting", () => libraryStorageCommands.relocate.call(name, locationId, directory));
export const detachLibrary = (name: string, locationId: string) =>
  withModule("setting", () => libraryStorageCommands.detach.call(name, locationId));
export const readLibraryMoves = () =>
  withModule("setting", () => libraryStorageCommands.moves.call());
export const moveLibraryDirectory = (request: MoveLibraryRequest) =>
  withModule("setting", () => libraryStorageCommands.move.call(request));
export const readLibraryFileContext = (
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => libraryStorageCommands.context.call(scope));
export const getRemoteResourceMapping = (
  url: string,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => libraryStorageCommands.remoteCached.call(url, scope));
export const rememberRemoteResource = (
  url: string,
  filename: string,
  scope: LibraryFileScope | undefined = currentCommandScope()
) => withModule("setting", () => libraryStorageCommands.rememberRemote.call(url, filename, scope));
