import fs from "node:fs/promises";
import path from "node:path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import type { LibraryTree } from "./tree";
import { isMissingFile, LibraryStorageError } from "./error";
import { isAbsoluteDirectory, writeJsonAtomically } from "./files";
import { parseLibraryLocation } from "./registry";
import { validRuntimeSources, type RuntimeSourceReceipt } from "../runtime-assets";

export type LibraryMigrationPhase =
  | "copying"
  | "copied"
  | "adapting"
  | "ready"
  | "published"
  | "restarting"
  | "committed"
  | "complete";

export interface LibraryMigrationJob {
  version: 1;
  id: string;
  source: LibraryLocation;
  target: string;
  staging: string;
  phase: LibraryMigrationPhase;
  original?: LibraryTree;
  installed?: LibraryTree;
  retainedCandidates: string[];
  retainedSource: string[];
  retirement?: string;
  runtimes?: RuntimeSourceReceipt[];
  models?: Array<{
    source: string;
    relative: "models" | "embedding-models";
    original?: LibraryTree;
  }>;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const phase = (value: unknown): value is LibraryMigrationPhase =>
  typeof value === "string" &&
  [
    "copying",
    "copied",
    "adapting",
    "ready",
    "published",
    "restarting",
    "committed",
    "complete",
  ].includes(value);

function tree(value: unknown): value is LibraryTree {
  return (
    object(value) &&
    Array.isArray(value.directories) &&
    value.directories.every(item => typeof item === "string") &&
    Array.isArray(value.files) &&
    value.files.every(
      file =>
        object(file) &&
        typeof file.relative === "string" &&
        typeof file.identity === "string" &&
        typeof file.size === "number" &&
        Number.isSafeInteger(file.size) &&
        file.size >= 0 &&
        typeof file.mode === "number" &&
        typeof file.atimeMs === "number" &&
        typeof file.mtimeMs === "number" &&
        typeof file.digest === "string" &&
        /^[a-f\d]{64}$/.test(file.digest)
    )
  );
}

export async function readMigrationJob(filename: string): Promise<LibraryMigrationJob | null> {
  let raw: string;
  try {
    raw = await fs.readFile(filename, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  const invalid = () =>
    new LibraryStorageError("invalid-registry", "迁移记录无法确认，已保留源和候选目录");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (
    !object(value) ||
    value.version !== 1 ||
    typeof value.id !== "string" ||
    !/^[A-Za-z\d_-]{1,128}$/.test(value.id) ||
    !object(value.source) ||
    !["directory", "legacy"].includes(String(value.source.layout)) ||
    !isAbsoluteDirectory(value.target) ||
    !isAbsoluteDirectory(value.staging) ||
    path.dirname(value.staging) !== path.dirname(value.target) ||
    !path.basename(value.staging).startsWith(".tau-library-move-") ||
    !phase(value.phase) ||
    !Array.isArray(value.retainedCandidates) ||
    !value.retainedCandidates.every(
      item =>
        isAbsoluteDirectory(item) &&
        path.dirname(item) === path.dirname(value.target as string) &&
        path.basename(item).startsWith(".tau-library-move-")
    ) ||
    !Array.isArray(value.retainedSource) ||
    !value.retainedSource.every(item => typeof item === "string") ||
    (value.runtimes !== undefined && !validRuntimeSources(value.runtimes)) ||
    (value.models !== undefined &&
      (!Array.isArray(value.models) ||
        value.models.some(
          item =>
            !object(item) ||
            !isAbsoluteDirectory(item.source) ||
            !["models", "embedding-models"].includes(String(item.relative)) ||
            (item.original !== undefined && !tree(item.original))
        ))) ||
    (value.retirement !== undefined &&
      (!isAbsoluteDirectory(value.retirement) ||
        path.dirname(value.retirement) !== path.dirname(value.target) ||
        !path.basename(value.retirement).startsWith(".tau-library-move-"))) ||
    (value.phase !== "copying" && !tree(value.original)) ||
    (["ready", "published", "committed", "complete"].includes(String(value.phase)) &&
      !tree(value.installed))
  )
    throw invalid();
  return {
    version: 1,
    id: value.id,
    source: parseLibraryLocation(value.source),
    target: value.target,
    staging: value.staging,
    phase: value.phase,
    ...(tree(value.original) ? { original: value.original } : {}),
    ...(tree(value.installed) ? { installed: value.installed } : {}),
    retainedCandidates: [...value.retainedCandidates],
    retainedSource: [...value.retainedSource],
    ...(typeof value.retirement === "string" ? { retirement: value.retirement } : {}),
    ...(validRuntimeSources(value.runtimes) ? { runtimes: structuredClone(value.runtimes) } : {}),
    ...(Array.isArray(value.models)
      ? { models: structuredClone(value.models) as LibraryMigrationJob["models"] }
      : {}),
  };
}

export function saveMigrationJob(filename: string, job: LibraryMigrationJob): Promise<void> {
  return writeJsonAtomically(filename, job);
}
