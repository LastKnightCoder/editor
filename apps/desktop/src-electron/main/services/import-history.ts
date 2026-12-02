import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ImportObjectReceipt } from "@/commands/contracts/content-import";

/** Receipts contain identities only; large imports never put their full ledger in localStorage. */
export class ImportHistory {
  private readonly db: Database.Database;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, source_id TEXT NOT NULL); CREATE TABLE IF NOT EXISTS receipts (id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, receipt TEXT NOT NULL); CREATE INDEX IF NOT EXISTS receipts_run ON receipts(run_id,id)"
    );
    if (this.db.pragma("user_version", { simple: true }) === 0)
      this.db.transaction(() => {
        this.db
          .exec(`CREATE TABLE receipts_upgrade (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, receipt TEXT NOT NULL);
        INSERT INTO receipts_upgrade(id,run_id,receipt)
        SELECT id,run_id,CASE WHEN json_valid(receipt) THEN json_patch(
          json_object('kind',json_extract(receipt,'$.kind'),'id',json_extract(receipt,'$.id'),'sourceId',json_extract(receipt,'$.sourceId'),'createdAt',json_extract(receipt,'$.createdAt')),
          json_patch(CASE WHEN json_type(receipt,'$.contentId')='integer' THEN json_object('contentId',json_extract(receipt,'$.contentId')) ELSE '{}' END,
          CASE WHEN json_type(receipt,'$.documentId')='text' THEN json_object('documentId',json_extract(receipt,'$.documentId')) ELSE '{}' END)
        ) ELSE receipt END FROM receipts;
        DROP TABLE receipts; ALTER TABLE receipts_upgrade RENAME TO receipts;
        CREATE INDEX receipts_run ON receipts(run_id,id); PRAGMA user_version=1;`);
      })();
  }
  begin(runId: string, sourceId: string) {
    if (!/^[a-z0-9-]{1,100}$/i.test(runId)) throw new Error("无效的导入运行身份");
    this.db.prepare("INSERT INTO runs(id,source_id) VALUES (?,?)").run(runId, sourceId);
  }
  assert(runId: string, sourceId: string) {
    const run = this.db
      .prepare<[string], { source_id: string }>("SELECT source_id FROM runs WHERE id=?")
      .get(runId);
    if (run?.source_id !== sourceId) throw new Error("导入记录属于另一份资料库");
  }
  add(runId: string, receipt: ImportObjectReceipt) {
    this.assert(runId, receipt.sourceId);
    this.db.prepare("INSERT INTO receipts(run_id,receipt) VALUES (?,?)").run(
      runId,
      JSON.stringify({
        kind: receipt.kind,
        id: receipt.id,
        sourceId: receipt.sourceId,
        createdAt: receipt.createdAt,
        contentId: receipt.contentId,
        documentId: receipt.documentId,
      })
    );
  }
  page(runId: string, sourceId: string, after: number) {
    this.assert(runId, sourceId);
    return this.db
      .prepare<[string, number], { id: number; receipt: string }>(
        "SELECT id,receipt FROM receipts WHERE run_id=? AND id>? ORDER BY id LIMIT 128"
      )
      .all(runId, after)
      .map(row => ({ id: row.id, receipt: JSON.parse(row.receipt) as ImportObjectReceipt }));
  }
  remove(runId: string, id: number) {
    this.db.prepare("DELETE FROM receipts WHERE run_id=? AND id=?").run(runId, id);
  }
  receipt(runId: string, sourceId: string, id: number): ImportObjectReceipt {
    this.assert(runId, sourceId);
    const row = this.db
      .prepare<[string, number], { receipt: string }>(
        "SELECT receipt FROM receipts WHERE run_id=? AND id=?"
      )
      .get(runId, id);
    if (!row) throw new Error("导入回执不存在，请重新读取导入记录");
    return JSON.parse(row.receipt) as ImportObjectReceipt;
  }
  count(runId: string, sourceId: string) {
    this.assert(runId, sourceId);
    return (
      this.db
        .prepare<[string], { count: number }>(
          "SELECT count(*) AS count FROM receipts WHERE run_id=?"
        )
        .get(runId)?.count ?? 0
    );
  }
  get open(): boolean {
    return this.db.open;
  }
  close() {
    this.db.close();
  }
}

const histories = new Map<string, ImportHistory>();
export function importHistory(database: Database.Database): ImportHistory {
  if (database.memory || !database.name) throw new Error("导入回执需要明确的资料库文件");
  const filename = join(dirname(database.name), "import-history.sqlite");
  let history = histories.get(filename);
  if (!history?.open) {
    history = new ImportHistory(filename);
    histories.set(filename, history);
  }
  return history;
}
