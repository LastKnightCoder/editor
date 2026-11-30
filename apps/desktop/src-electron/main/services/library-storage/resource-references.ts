import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { withLibraryDatabaseSnapshot } from "./database-files";
import { upgradeHistoryBackup } from "../../modules/main-history-payload";
import { legacyLibraryScope, extractLegacyLibraryState } from "./legacy-state";
import { LibraryResourceReferences, scanSqliteResourceReferences } from "./resource-inventory";
import { collectLibraryTree } from "./tree";
import { isMissingFile } from "./error";

export const libraryStateDatabases = [
  "import-history.sqlite",
  "local-content/content.db",
  "collaboration/collaboration.db",
  "whiteboard-documents/state.db",
  "whiteboard-documents/journal.db",
] as const;

/** 本库当前、可恢复与待提交材料共用同一引用口径，读取一律在私有 SQLite 快照中进行。 */
export async function collectLibraryResourceReferences(
  location: LibraryLocation
): Promise<LibraryResourceReferences> {
  const references = new LibraryResourceReferences();
  const scope = await withLibraryDatabaseSnapshot(path.join(location.root, location.name), db => {
    const source = db.prepare("SELECT source_id FROM library_identity WHERE id=1").pluck().get();
    if (!location.sourceId || source !== location.sourceId)
      throw new Error("资源扫描的资料库来源与登记不匹配");
    scanSqliteResourceReferences(db, references);
    return location.layout === "legacy" ? legacyLibraryScope(db, location) : undefined;
  });
  for (const relative of libraryStateDatabases) {
    const filename = path.join(location.root, relative);
    const exists = await fs.lstat(filename).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!exists) continue;
    await withLibraryDatabaseSnapshot(
      filename,
      db => {
        // 历史保全表按需升级，扫描前先在私有副本补齐，保持源文件不变。
        db.transaction(() => upgradeHistoryBackup(db, "main"))();
        if (scope) extractLegacyLibraryState(db, scope);
        scanSqliteResourceReferences(db, references);
      },
      { writableCopy: true }
    );
  }
  const base = location.name.replace(/\.db$/, "");
  for (const relative of [path.join("sessions", base), path.join("vibe-learning", base)]) {
    const directory = path.join(location.root, relative);
    const exists = await fs.lstat(directory).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!exists) continue;
    for (const file of (await collectLibraryTree(directory)).files) {
      if (!/\.(jsonl|md)$/i.test(file.relative)) continue;
      const lines = createInterface({
        input: createReadStream(path.join(directory, file.relative), { encoding: "utf8" }),
        crlfDelay: Infinity,
      });
      for await (const line of lines) references.add(line);
    }
  }
  return references;
}
