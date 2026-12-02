import type Database from "better-sqlite3";
import {
  canonicalJson,
  readHistoryResourceSet,
  type HistoryResourceSet,
  sqlValue,
} from "@tau/db-schema/replication";
import type { HistoryResourceVersion } from "@tau/collaboration";
import { decodeHistoryPayload } from "../history-payload";
import {
  expectedHistoryResourceValue,
  historyResourcePayloadHash,
} from "../collaboration/history-resource-admission";

interface Version extends HistoryResourceVersion {
  sequence: number;
}

/** 清单绑定封口后的原载荷，不从后来同路径的文件推断历史内容。 */
export class HistoryResourceSets {
  constructor(private readonly db: Database.Database) {}
  private read(id: string): Version | undefined {
    const row = this.db
      .prepare(
        "SELECT id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,payload_codec,retired FROM content_history_versions WHERE id=?"
      )
      .get(id) as (Version & { payload_codec: string }) | undefined;
    return (
      row && {
        ...row,
        state: row.state === null ? null : decodeHistoryPayload(row.payload_codec, row.state),
      }
    );
  }
  private expected(version: Version): HistoryResourceSet {
    return expectedHistoryResourceValue(version, (table, key) => {
      if (table !== "content_history_versions" || key.length !== 1 || key[0]?.kind !== "text")
        throw new Error("历史资源准备读取地址无效");
      const row = this.db
        .prepare("SELECT * FROM content_history_versions WHERE id=?")
        .safeIntegers(true)
        .get(key[0].value) as Record<string, null | string | bigint | Buffer> | undefined;
      return (
        row &&
        Object.fromEntries(Object.entries(row).map(([column, value]) => [column, sqlValue(value)]))
      );
    });
  }
  prepare(documentId: string, limit = 16): boolean {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64)
      throw new Error("历史资源准备批次超过预算");
    if (this.db.inTransaction) throw new Error("历史资源回放不能持有业务写锁");
    const ids = this.db
      .prepare(`SELECT v.id FROM content_history_versions v LEFT JOIN content_history_resources r ON r.version_id=v.id
      WHERE v.document_id=? AND r.version_id IS NULL AND (json_extract(v.metadata,'$.kind')!='edit' OR json_extract(v.metadata,'$.sealed')=1) ORDER BY v.sequence LIMIT ?`)
      .pluck()
      .all(documentId, limit) as string[];
    for (const id of ids) {
      this.prepareVersion(id);
    }
    return !this.db
      .prepare(
        `SELECT 1 FROM content_history_versions v LEFT JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=? AND r.version_id IS NULL LIMIT 1`
      )
      .get(documentId);
  }
  prepareVersion(id: string): HistoryResourceSet {
    if (this.db.inTransaction) throw new Error("历史资源回放不能持有业务写锁");
    const version = this.read(id);
    if (!version) throw new Error("历史版本在准备期间已变化");
    const metadata = JSON.parse(version.metadata) as { kind?: string; sealed?: boolean };
    if (metadata.kind === "edit" && metadata.sealed !== true)
      throw new Error("历史版本尚未封口，资源原材料保留");
    const expected = this.expected(version);
    this.db.transaction(() => {
      const latest = this.read(id);
      if (!latest || historyResourcePayloadHash(latest) !== expected.payloadHash)
        throw new Error("历史资源准备期间原版本已变化，原材料保留");
      for (const resource of expected.resources)
        if (!this.db.prepare("SELECT 1 FROM resource_blobs WHERE id=?").get(resource))
          throw new Error("历史资源缺少清单，原版本保留");
      this.db
        .prepare("INSERT OR IGNORE INTO content_history_resources(version_id,data)VALUES(?,?)")
        .run(id, canonicalJson(expected));
      const saved = this.db
        .prepare("SELECT data FROM content_history_resources WHERE version_id=?")
        .pluck()
        .get(id);
      if (saved !== canonicalJson(expected))
        throw new Error("同一历史版本的资源清单矛盾，原材料保留");
    })();
    return expected;
  }
  verify(id: string): HistoryResourceSet {
    const version = this.read(id),
      raw = this.db
        .prepare("SELECT data FROM content_history_resources WHERE version_id=?")
        .pluck()
        .get(id);
    if (!version || typeof raw !== "string") throw new Error("历史资源清单尚未准备，原版本保留");
    const set = readHistoryResourceSet(JSON.parse(raw));
    if (canonicalJson(set) !== canonicalJson(this.expected(version)))
      throw new Error("历史资源清单与原版本不一致，原材料保留");
    return set;
  }
}
