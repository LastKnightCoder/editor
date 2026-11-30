import type Database from "better-sqlite3";
import {
  validateContentImportOrigin,
  type ContentImportOrigin,
} from "@tau/db-schema/content-import";

export function writeContentImportOrigin(db: Database.Database, contentId: number, value: unknown) {
  const origin = validateContentImportOrigin(value);
  db.prepare(
    "INSERT INTO content_import_origins(content_id,importer_id,source_id,created_at,updated_at,properties) VALUES (?,?,?,?,?,?)"
  ).run(
    contentId,
    origin.importerId,
    origin.sourceId,
    origin.createdAt ?? null,
    origin.updatedAt ?? null,
    JSON.stringify(origin.properties ?? {})
  );
}
export function readContentImportOrigin(
  db: Database.Database,
  contentId: number
): ContentImportOrigin | undefined {
  const row = db
    .prepare<
      [number],
      {
        importer_id: string;
        source_id: string;
        created_at: number | null;
        updated_at: number | null;
        properties: string;
      }
    >(
      "SELECT importer_id,source_id,created_at,updated_at,properties FROM content_import_origins WHERE content_id=?"
    )
    .get(contentId);
  if (!row) return undefined;
  return validateContentImportOrigin({
    importerId: row.importer_id,
    sourceId: row.source_id,
    ...(row.created_at !== null ? { createdAt: row.created_at } : {}),
    ...(row.updated_at !== null ? { updatedAt: row.updated_at } : {}),
    properties: JSON.parse(row.properties),
  });
}
