import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

interface TableStage {
  owner: Database.Database;
  directory: string;
  file: string;
  database: Database.Database;
  title: string;
  headers: string[];
  columnIds: string[];
  byteCount: number;
}

const stages = new Map<string, TableStage>();
const TABLE_BYTE_BUDGET = 128 * 1024 * 1024;

export function openImportTable(
  owner: Database.Database,
  input: { title: string; headers: string[] }
) {
  if (!input.headers.length || input.headers.some(header => typeof header !== "string"))
    throw new Error("无效的表格列");
  const directory = mkdtempSync(join(tmpdir(), "tau-import-table-"));
  const file = join(directory, "rows.db");
  const database = new Database(file);
  database.exec(
    "PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-2048; CREATE TABLE rows (value TEXT NOT NULL)"
  );
  const id = randomUUID();
  stages.set(id, {
    owner,
    directory,
    file,
    database,
    title: input.title,
    headers: input.headers,
    columnIds: input.headers.map(() => randomUUID()),
    byteCount: 2,
  });
  return id;
}

export function getImportTable(owner: Database.Database, id: string): TableStage {
  const stage = stages.get(id);
  if (!stage || stage.owner !== owner || !owner.open) throw new Error("表格导入会话已失效");
  return stage;
}

export function appendImportRows(owner: Database.Database, id: string, rows: string[][]) {
  const stage = getImportTable(owner, id);
  if (rows.length > 128 || JSON.stringify(rows).length > 32 * 1024 * 1024)
    throw new Error("表格数据页超过预算");
  const insert = stage.database.prepare("INSERT INTO rows(value) VALUES (?)");
  let addedBytes = 0;
  stage.database.transaction(() => {
    for (const row of rows) {
      if (
        !Array.isArray(row) ||
        row.length !== stage.headers.length ||
        row.some(cell => typeof cell !== "string")
      )
        throw new Error("无效的表格行");
      const value = JSON.stringify({
        id: randomUUID(),
        ...Object.fromEntries(stage.columnIds.map((column, index) => [column, row[index]])),
      });
      addedBytes += Buffer.byteLength(value, "utf8") + 1;
      if (stage.byteCount + addedBytes > TABLE_BYTE_BUDGET)
        throw new Error("表格超过 128 MiB 存储预算，请拆分后重新导入");
      insert.run(value);
    }
  })();
  stage.byteCount += addedBytes;
}

export function closeImportTable(owner: Database.Database, id: string) {
  const stage = stages.get(id);
  if (!stage || stage.owner !== owner) return;
  stages.delete(id);
  stage.database.close();
  rmSync(stage.directory, { recursive: true, force: true });
}

export function closeImportTables(owner: Database.Database) {
  for (const [id, stage] of stages) if (stage.owner === owner) closeImportTable(owner, id);
}
