import type Database from "better-sqlite3";
import DEFINITIONS_SQL from "@tau/db-schema/schema/main/11_contract_definitions.sql?raw";
import { validateContentContractsSync } from "@tau/db-schema/content-contracts-node";
import {
  readContractDictionaries,
  storeContractDictionary,
} from "@tau/database-replication/main/content-contract-store";
import { upgradeWalkDecks } from "./random-walk-storage";

export function needsContentContractStorageUpgrade(db: Database.Database): boolean {
  const columns = db.pragma("table_info(content_documents)") as { name: string }[];
  return (
    columns.some(column => column.name === "contracts") ||
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='content_contract_definitions'"
      )
      .get()
  );
}

/** 开库升级事务内转换物理布局，不改变正文修订、时间与历史。 */
export function upgradeContentContractStorage(db: Database.Database): void {
  db.exec(DEFINITIONS_SQL);
  const columns = db.pragma("table_info(content_documents)") as { name: string }[];
  if (columns.some(column => column.name === "contracts")) {
    const documents = db
      .prepare("SELECT content_id,format_version,contracts FROM content_documents")
      .all() as { content_id: number; format_version: number; contracts: string }[];
    const converted = documents.map(document => {
      if (document.format_version !== 2 && document.format_version !== 3)
        throw new Error("正文数据格式不兼容，已停止契约存储升级");
      return {
        id: document.content_id,
        version: document.format_version + 2,
        ids: storeContractDictionary(
          db,
          validateContentContractsSync(JSON.parse(document.contracts))
        ),
      };
    });
    db.exec("ALTER TABLE content_documents RENAME COLUMN contracts TO contract_ids");
    const write = db.prepare(
      "UPDATE content_documents SET contract_ids=?,format_version=? WHERE content_id=?"
    );
    for (const document of converted) write.run(document.ids, document.version, document.id);
  } else if (columns.some(column => column.name === "contract_ids")) {
    const rows = db.prepare("SELECT contract_ids FROM content_documents").all() as {
      contract_ids: string;
    }[];
    readContractDictionaries(
      db,
      rows.map(row => row.contract_ids)
    );
  }
  upgradeWalkDecks(db);
}
