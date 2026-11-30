import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { libraryRegistry } from "../../services/library-storage/host";

export const normalizeMainDbBase = (mainDbName: string): string => {
  return mainDbName.endsWith(".db") ? mainDbName.slice(0, -3) : mainDbName;
};

export const getIndexRootDir = (mainDbName: string): string => {
  return join(libraryRegistry.location(mainDbName).root, "index");
};

export const getIndexDbDir = (mainDbName: string): string => {
  return join(getIndexRootDir(mainDbName), normalizeMainDbBase(mainDbName));
};

export const ensureIndexDbDir = (mainDbName: string): void => {
  mkdirSync(getIndexDbDir(mainDbName), { recursive: true });
};
