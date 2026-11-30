import type { ImportTarget } from "@tau/content-import";

interface CreatedImport {
  target: ImportTarget;
  projectId?: number;
  entityIds: readonly number[];
  databaseIds?: readonly number[];
  docCount: number;
}

/** Use committed objects, including a project created before its first document failed. */
export function importedKind(result: CreatedImport): ImportTarget | "databases" | undefined {
  if (result.projectId !== undefined) return "project";
  if (result.docCount > 0 || result.entityIds?.length) return result.target;
  if (result.databaseIds?.length) return "databases";
  return undefined;
}
