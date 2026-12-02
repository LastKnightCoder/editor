import type Database from "better-sqlite3";
import path from "node:path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import {
  localContentHistoryId,
  localSessionId,
} from "../../modules/collaboration/session-identity";
import { sourceDraftKey } from "../../modules/collaboration/content-local-state";

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const tablesOf = (db: Database.Database) =>
  new Set(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map(row => row.name)
  );

export interface LegacyLibraryScope {
  location: LibraryLocation;
  documents: Set<string>;
  applicationDocuments?: Set<string>;
}

export function legacyLibraryScope(
  db: Database.Database,
  location: LibraryLocation
): LegacyLibraryScope {
  if (!location.sourceId) throw new Error("请先正常打开旧资料库以确认来源身份，再迁移目录");
  const tables = tablesOf(db);
  const documents = new Set<string>();
  if (tables.has("content_documents")) {
    for (const row of db
      .prepare(
        "SELECT d.document_id,c.id,c.create_time FROM content_documents d JOIN contents c ON d.content_id=c.id"
      )
      .iterate() as Iterable<{ document_id: string; id: number; create_time: number }>) {
      documents.add(row.document_id);
      const history = localContentHistoryId({
        librarySourceId: location.sourceId,
        contentDocumentId: row.document_id,
      });
      if (history) documents.add(history);
      for (const root of [location.root, ...location.historicalRoots])
        documents.add(localSessionId(path.join(root, location.name), row.id, row.create_time));
    }
  }
  for (const table of ["collaboration_bindings", "whiteboard_documents"])
    if (tables.has(table))
      for (const row of db
        .prepare(`SELECT document_id FROM ${quote(table)}`)
        .iterate() as Iterable<{ document_id: string }>)
        documents.add(row.document_id);
  return { location, documents };
}

/** 只用于私有候选状态库，按库名与来源身份提取，保留选中行的所有字段和二进制。 */
export function extractLegacyLibraryState(db: Database.Database, scope: LegacyLibraryScope): void {
  const applicationDocuments = (scope.applicationDocuments ??= new Set<string>());
  const names = new Set([scope.location.name, scope.location.name.replace(/\.db$/, "")]);
  const owned = (value: unknown): boolean => {
    if (!object(value)) return false;
    if (typeof value.databaseName === "string" && names.has(value.databaseName)) {
      const source = value.librarySourceId ?? value.sourceId;
      return source === undefined || source === scope.location.sourceId;
    }
    if (typeof value.workspaceId === "string" && names.has(value.workspaceId)) return true;
    return Object.values(value).some(item => object(item) && owned(item));
  };
  const tables = tablesOf(db);
  db.transaction(() => {
    const importHistory = tables.has("runs") && tables.has("receipts");
    if (importHistory) {
      if (Number(db.pragma("user_version", { simple: true })) > 1)
        throw new Error("导入回执格式高于当前版本，未提交迁移");
      db.prepare(
        "DELETE FROM receipts WHERE run_id NOT IN (SELECT id FROM runs WHERE source_id=?)"
      ).run(scope.location.sourceId);
      db.prepare("DELETE FROM runs WHERE source_id<>?").run(scope.location.sourceId);
    }
    if (tables.has("sessions")) {
      for (const row of db.prepare("SELECT id,metadata FROM sessions").all() as Array<{
        id: string;
        metadata: string;
      }>) {
        const metadata: unknown = JSON.parse(row.metadata);
        if (
          object(metadata) &&
          metadata.id === row.id &&
          metadata.mode !== "local" &&
          metadata.source == null &&
          typeof metadata.serverUrl === "string" &&
          /^https?:\/\//.test(metadata.serverUrl)
        ) {
          // 未绑定主库的共享房间属于应用离线缓存，不为它补造资料库来源。
          applicationDocuments.add(row.id);
          scope.documents.add(row.id);
        } else if (owned(metadata) || scope.documents.has(row.id)) scope.documents.add(row.id);
        else if (
          !object(metadata) ||
          !object(metadata.source) ||
          typeof metadata.source.databaseName !== "string"
        )
          throw new Error("存在无法识别归属的本机会话，已保留原状态");
      }
    }
    if (tables.has("settings")) {
      for (const row of db
        .prepare("SELECT key,value FROM settings WHERE key LIKE 'whiteboard-binding:%'")
        .all() as Array<{ key: string; value: string }>) {
        if (![...names].some(name => row.key.startsWith(`whiteboard-binding:${name}:`))) continue;
        const binding: unknown = JSON.parse(row.value);
        if (!object(binding) || typeof binding.documentId !== "string")
          throw new Error("白板共享绑定无法确认");
        scope.documents.add(binding.documentId);
        const prefix = [...names].find(name => row.key.startsWith(`whiteboard-binding:${name}:`));
        if (!prefix) throw new Error("白板共享绑定缺少资料库归属");
        scope.documents.add(row.key.slice(`whiteboard-binding:${prefix}:`.length));
      }
    }
    db.exec(
      "CREATE TEMP TABLE library_owned_documents(id TEXT PRIMARY KEY); CREATE TEMP TABLE library_owned_workspaces(id TEXT PRIMARY KEY); CREATE TEMP TABLE library_application_documents(id TEXT PRIMARY KEY)"
    );
    const insert = db.prepare("INSERT OR IGNORE INTO temp.library_owned_documents VALUES(?)");
    for (const id of scope.documents) insert.run(id);
    for (const id of applicationDocuments)
      db.prepare("INSERT INTO temp.library_application_documents VALUES(?)").run(id);
    for (const name of names)
      db.prepare("INSERT INTO temp.library_owned_workspaces VALUES(?)").run(name);
    if (tables.has("documents")) {
      for (const row of db.prepare("SELECT document_id,identity FROM documents").all() as Array<{
        document_id: string;
        identity: string;
      }>) {
        if (owned(JSON.parse(row.identity))) {
          scope.documents.add(row.document_id);
          insert.run(row.document_id);
        } else db.prepare("DELETE FROM documents WHERE document_id=?").run(row.document_id);
      }
    }
    const known = new Set([
      "settings",
      "sessions",
      "documents",
      "checkpoint_reclaims",
      "remote_branches",
      "remote_receipts",
      ...(importHistory ? ["runs", "receipts"] : []),
    ]);
    for (const table of tables) {
      if (known.has(table)) continue;
      const columns = new Set(
        (db.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{ name: string }>).map(
          row => row.name
        )
      );
      if (columns.has("workspace_id"))
        db.prepare(
          `DELETE FROM ${quote(table)} WHERE workspace_id NOT IN (SELECT id FROM temp.library_owned_workspaces)${columns.has("document_id") ? " AND NOT (workspace_id='application' AND document_id IN (SELECT id FROM temp.library_application_documents))" : ""}`
        ).run();
      else if (columns.has("document_id"))
        db.prepare(
          `DELETE FROM ${quote(table)} WHERE document_id NOT IN (SELECT id FROM temp.library_owned_documents)`
        ).run();
      else if (table === "library_history_backup" && columns.has("cache_id"))
        db.prepare(
          "DELETE FROM library_history_backup WHERE cache_id NOT IN (SELECT id FROM temp.library_owned_documents)"
        ).run();
      else if (db.prepare(`SELECT 1 FROM ${quote(table)} LIMIT 1`).get())
        throw new Error(`本机状态表 ${table} 尚无归属提取规则，未提交迁移`);
    }
    if (tables.has("sessions"))
      db.exec("DELETE FROM sessions WHERE id NOT IN (SELECT id FROM temp.library_owned_documents)");
    for (const table of ["remote_branches", "remote_receipts"]) {
      if (!tables.has(table)) continue;
      for (const row of db.prepare(`SELECT DISTINCT scope FROM ${quote(table)}`).all() as Array<{
        scope: string;
      }>) {
        const parts: unknown = JSON.parse(row.scope);
        if (
          !Array.isArray(parts) ||
          parts.length !== 3 ||
          !parts.every(value => typeof value === "string")
        )
          throw new Error("白板远端分支归属记录无法确认，已保留原材料");
        if (!scope.documents.has(parts[2]))
          db.prepare(`DELETE FROM ${quote(table)} WHERE scope=?`).run(row.scope);
      }
    }
    if (tables.has("documents")) {
      // 日志的 document_id 是包含来源身份的复合键。
      for (const table of ["updates", "holds"])
        if (tables.has(table))
          db.prepare(
            `DELETE FROM ${quote(table)} WHERE document_id NOT IN (SELECT document_id FROM documents)`
          ).run();
    }
    if (tables.has("checkpoint_reclaims")) {
      for (const row of db
        .prepare("SELECT target_key,source_key FROM checkpoint_reclaims")
        .all() as Array<{ target_key: string; source_key: string }>) {
        const belongs = (key: string) => {
          const parts: unknown = JSON.parse(key);
          return (
            Array.isArray(parts) &&
            typeof parts[0] === "string" &&
            names.has(parts[0]) &&
            parts[1] === scope.location.sourceId
          );
        };
        if (!belongs(row.target_key) && !belongs(row.source_key))
          db.prepare("DELETE FROM checkpoint_reclaims WHERE target_key=?").run(row.target_key);
      }
    }
    if (tables.has("settings")) {
      const exactKeys = new Set<string>();
      if (tables.has("input_drafts"))
        for (const row of db
          .prepare("SELECT view_id,node_id,field FROM input_drafts")
          .all() as Array<{ view_id: string; node_id: string; field: string }>)
          exactKeys.add(sourceDraftKey(row.view_id, row.node_id, row.field));
      if (tables.has("whiteboard_publications"))
        for (const row of db
          .prepare("SELECT operation_id FROM whiteboard_publications")
          .all() as Array<{ operation_id: string }>)
          exactKeys.add("whiteboard-publication-receipt:" + row.operation_id);
      for (const row of db.prepare("SELECT key,value FROM settings").all() as Array<{
        key: string;
        value: string;
      }>) {
        let value: unknown;
        try {
          value = JSON.parse(row.value);
        } catch {
          throw new Error("本机设置无法解析，未提交迁移");
        }
        const device = /^(?:identity:|nickname$|localDeviceId$)/.test(row.key);
        const nameScoped = [...names].some(
          name =>
            row.key.startsWith(`generation:${name}:`) ||
            (/^whiteboard-(?:binding|unshare|install):/.test(row.key) &&
              row.key.split(":")[1] === name)
        );
        const documentScoped = [...scope.documents].some(
          id => row.key.endsWith(":" + id) || row.key.includes(":" + id + ":")
        );
        if (device || !(nameScoped || documentScoped || exactKeys.has(row.key) || owned(value)))
          db.prepare("DELETE FROM settings WHERE key=?").run(row.key);
      }
    }
    db.exec(
      "DROP TABLE temp.library_owned_documents; DROP TABLE temp.library_owned_workspaces; DROP TABLE temp.library_application_documents"
    );
  }).immediate();
  if (db.pragma("quick_check", { simple: true }) !== "ok")
    throw new Error("提取的本机状态未通过完整性检查");
}
