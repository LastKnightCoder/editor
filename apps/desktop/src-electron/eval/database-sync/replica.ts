import { DatabaseSync, constants, type Session } from "./native.ts";
import { createHash, randomUUID } from "node:crypto";

export type Cell = string | number | bigint | Uint8Array | null;
export type Row = Record<string, unknown>;
const prefix = "_spike_replica_";
const maxPacketBytes = 4 * 1024 * 1024;
const encoder = (value: unknown): Uint8Array => new Uint8Array(Buffer.from(JSON.stringify(value)));
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
function text(row: Row | undefined, key: string): string {
  const value = row?.[key];
  if (typeof value !== "string") throw new Error(`INVALID_STORED_${key}`);
  return value;
}
function binary(row: Row, key: string): Uint8Array {
  const value = row[key];
  if (!ArrayBuffer.isView(value)) throw new Error(`INVALID_BINARY_${key}`);
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
}
function object(bytes: Uint8Array): Record<string, unknown> {
  const value: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("INVALID_MESSAGE");
  return value as Record<string, unknown>;
}
interface Packet {
  protocol: number;
  library: string;
  device: string;
  sequence: number;
  id: string;
  version: number;
  schema: string;
  changeHash: string;
  changes: string;
}
export interface Reply {
  id: string;
  hash: string;
  applied: boolean;
  code: string;
}
function packet(bytes: Uint8Array): Packet {
  if (bytes.byteLength > maxPacketBytes) throw new Error("PACKET_TOO_LARGE");
  const value = object(bytes);
  if (
    typeof value.protocol !== "number" ||
    typeof value.version !== "number" ||
    typeof value.sequence !== "number" ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 1 ||
    typeof value.library !== "string" ||
    typeof value.device !== "string" ||
    typeof value.id !== "string" ||
    value.id !== `${value.device}:${value.sequence}` ||
    typeof value.schema !== "string" ||
    typeof value.changeHash !== "string" ||
    typeof value.changes !== "string"
  )
    throw new Error("INVALID_PACKET");
  const changes = Buffer.from(value.changes, "base64");
  if (changes.toString("base64") !== value.changes || digest(changes) !== value.changeHash)
    throw new Error("CHANGESET_CORRUPT");
  return {
    protocol: value.protocol,
    library: value.library,
    device: value.device,
    sequence: value.sequence,
    id: value.id,
    version: value.version,
    schema: value.schema,
    changeHash: value.changeHash,
    changes: value.changes,
  };
}
type Catalog = { hash: string; tables: { name: string; keys: string[] }[] };
export interface Commit {
  origin: "local" | "remote" | "schema";
  tables: readonly string[];
}

/** 实验适配器；生产驱动接入和冲突决策尚未实现。 */
export class Replica {
  readonly db: DatabaseSync;
  readonly connectionId = randomUUID();
  readonly device: string;
  readonly library: string;
  private catalog: Catalog;
  private listeners = new Set<(change: Commit) => void>();
  private localListeners = new Set<() => void>();
  private closed = false;
  private writing = false;
  readonly hooks: { beforeLocalCommit?: () => void; beforeApplyCommit?: () => void } = {};
  constructor(path: string, identity: { device: string; library: string; version?: number }) {
    this.db = new DatabaseSync(path);
    this.device = identity.device;
    this.library = identity.library;
    try {
      this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS ${prefix}state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS ${prefix}outbox(id TEXT PRIMARY KEY,packet BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS ${prefix}inbox(id TEXT PRIMARY KEY,device TEXT NOT NULL,sequence INTEGER NOT NULL,hash TEXT NOT NULL,packet BLOB NOT NULL,status TEXT NOT NULL,error TEXT);
        CREATE TABLE IF NOT EXISTS ${prefix}heads(device TEXT PRIMARY KEY,sequence INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS ${prefix}sent(id TEXT PRIMARY KEY,hash TEXT NOT NULL);`);
      for (const [key, value] of Object.entries({
        device: identity.device,
        library: identity.library,
        version: String(identity.version ?? 1),
        sequence: "0",
      }))
        this.db.prepare(`INSERT OR IGNORE INTO ${prefix}state VALUES (?,?)`).run(key, value);
      if (this.state("device") !== identity.device || this.state("library") !== identity.library)
        throw new Error("LOCAL_IDENTITY_CONFLICT");
      this.catalog = this.inspect();
      this.assertKeys();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private state(key: string) {
    return text(this.db.prepare(`SELECT value FROM ${prefix}state WHERE key=?`).get(key), "value");
  }
  private setState(key: string, value: string) {
    this.db.prepare(`UPDATE ${prefix}state SET value=? WHERE key=?`).run(value, key);
  }
  get version() {
    return Number(this.state("version"));
  }
  get schema() {
    return this.catalog.hash;
  }
  query(sql: string, ...params: Cell[]): Row[] {
    return this.db.prepare(sql).all(...params);
  }
  subscribe(listener: (change: Commit) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  onOutbound(listener: () => void) {
    this.localListeners.add(listener);
    return () => {
      this.localListeners.delete(listener);
    };
  }
  private notify(origin: Commit["origin"], tables = this.catalog.tables.map(table => table.name)) {
    for (const listener of this.listeners) {
      try {
        listener({ origin, tables });
      } catch (error) {
        console.warn("[replica-spike] committed observer failed", error);
      }
    }
    if (origin === "local")
      for (const listener of this.localListeners) {
        try {
          listener();
        } catch (error) {
          console.warn("[replica-spike] outbound observer failed", error);
        }
      }
  }
  private inspect(): Catalog {
    const definitions = this.db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type,name"
      )
      .all()
      .filter(
        row =>
          !text(row, "name").startsWith("sqlite_") &&
          !text(row, "name").startsWith(prefix) &&
          !text(row, "tbl_name").startsWith(prefix)
      );
    const tables = definitions
      .filter(row => row.type === "table")
      .map(row => {
        const name = text(row, "name");
        const keys = this.db
          .prepare(`PRAGMA table_info(${quoted(name)})`)
          .all()
          .filter(column => Number(column.pk) > 0)
          .sort((a, b) => Number(a.pk) - Number(b.pk))
          .map(column => text(column, "name"));
        if (!keys.length) throw new Error(`PRIMARY_KEY_REQUIRED:${name}`);
        return { name, keys };
      });
    if (!tables.length) throw new Error("EMPTY_REPLICATED_SCHEMA");
    return { hash: digest(JSON.stringify(definitions)), tables };
  }
  private assertKeys(catalog = this.catalog) {
    for (const table of catalog.tables)
      if (
        this.db
          .prepare(
            `SELECT 1 FROM ${quoted(table.name)} WHERE ${table.keys.map(key => `${quoted(key)} IS NULL`).join(" OR ")} LIMIT 1`
          )
          .get()
      )
        throw new Error(`NULL_PRIMARY_KEY:${table.name}`);
  }
  private transaction<T>(write: () => T): T {
    if (this.writing) throw new Error("NESTED_REPLICA_TRANSACTION");
    this.db.exec("BEGIN IMMEDIATE");
    this.writing = true;
    try {
      const result = write();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.writing = false;
    }
  }
  write(write: (db: DatabaseSync) => unknown): Uint8Array | undefined {
    let session: Session | undefined;
    let result: Uint8Array | undefined;
    try {
      result = this.transaction(() => {
        session = this.db.createSession();
        const returned = write(this.db);
        if (returned && typeof returned === "object" && "then" in returned)
          throw new Error("ASYNC_TRANSACTION_NOT_ALLOWED");
        if (this.inspect().hash !== this.catalog.hash) throw new Error("DDL_REQUIRES_MIGRATION");
        this.assertKeys();
        const changes = session.changeset();
        session.close();
        session = undefined;
        if (!changes.byteLength) return undefined;
        const sequence = Number(this.state("sequence")) + 1;
        const value: Packet = {
          protocol: 1,
          library: this.library,
          device: this.device,
          sequence,
          id: `${this.device}:${sequence}`,
          version: this.version,
          schema: this.schema,
          changeHash: digest(changes),
          changes: Buffer.from(changes).toString("base64"),
        };
        const bytes = encoder(value);
        if (bytes.byteLength > maxPacketBytes) throw new Error("PACKET_TOO_LARGE");
        this.db.prepare(`INSERT INTO ${prefix}outbox VALUES (?,?)`).run(value.id, bytes);
        this.setState("sequence", String(sequence));
        this.hooks.beforeLocalCommit?.();
        return bytes;
      });
    } finally {
      session?.close();
    }
    if (result) this.notify("local");
    return result;
  }
  pending(): Uint8Array[] {
    return this.db
      .prepare(`SELECT packet FROM ${prefix}outbox ORDER BY rowid`)
      .all()
      .map(row => binary(row, "packet"));
  }
  inbox() {
    return this.db.prepare(`SELECT id,status,error FROM ${prefix}inbox ORDER BY rowid`).all();
  }
  private suspendTriggers() {
    const triggers = ["main", "temp"].flatMap(schema =>
      this.db
        .prepare(`SELECT name,sql FROM ${schema}.sqlite_master WHERE type='trigger' ORDER BY name`)
        .all()
        .map(row => ({ schema, name: text(row, "name"), sql: text(row, "sql") }))
    );
    for (const trigger of triggers)
      this.db.exec(`DROP TRIGGER ${trigger.schema}.${quoted(trigger.name)}`);
    return () => {
      for (const trigger of triggers)
        this.db.exec(
          trigger.schema === "temp"
            ? trigger.sql.replace(/^CREATE\s+TRIGGER/i, "CREATE TEMP TRIGGER")
            : trigger.sql
        );
    };
  }
  receive(bytes: Uint8Array): Reply {
    if (this.writing) throw new Error("RECEIVE_DURING_LOCAL_TRANSACTION");
    const value = packet(bytes),
      hash = digest(bytes);
    if (value.library !== this.library || value.device === this.device)
      throw new Error("SOURCE_MISMATCH");
    const existing = this.db
      .prepare(`SELECT hash,status FROM ${prefix}inbox WHERE id=?`)
      .get(value.id);
    if (existing && text(existing, "hash") !== hash) throw new Error("BATCH_IDENTITY_CONFLICT");
    const reply = (applied: boolean, code: string): Reply => ({
      id: value.id,
      hash,
      applied,
      code,
    });
    if (existing?.status === "applied") return reply(true, "DUPLICATE");
    this.db
      .prepare(`INSERT OR IGNORE INTO ${prefix}inbox VALUES (?,?,?,?,?,'pending',NULL)`)
      .run(value.id, value.device, value.sequence, hash, bytes);
    const blocked = (code: string) => {
      this.db
        .prepare(`UPDATE ${prefix}inbox SET status='blocked',error=? WHERE id=?`)
        .run(code, value.id);
      return reply(false, code);
    };
    if (value.protocol !== 1) return blocked("PROTOCOL_MISMATCH");
    if (value.version !== this.version || value.schema !== this.schema)
      return blocked("SCHEMA_MISMATCH");
    const head = this.db
      .prepare(`SELECT sequence FROM ${prefix}heads WHERE device=?`)
      .get(value.device);
    if (value.sequence !== Number(head?.sequence ?? 0) + 1) return blocked("MISSING_PREDECESSOR");
    const touched = new Set<string>();
    try {
      // 原生 changeset 已携带级联结果；实验关闭本连接的重复级联，提交前完整复核外键。
      this.db.exec("PRAGMA foreign_keys=OFF");
      this.transaction(() => {
        // 实验用事务性 DDL 暂停副作用；生产需要驱动级触发器控制，不能照搬此实现。
        const restore = this.suspendTriggers();
        this.db.exec("PRAGMA defer_foreign_keys=ON");
        let conflict = 0;
        const applied = this.db.applyChangeset(Buffer.from(value.changes, "base64"), {
          filter: table => {
            if (table.startsWith(prefix) || !this.catalog.tables.some(item => item.name === table))
              throw new Error("UNEXPECTED_TABLE");
            touched.add(table);
            return true;
          },
          onConflict: reason => {
            conflict = reason;
            return constants.SQLITE_CHANGESET_ABORT;
          },
        });
        if (!applied) throw new Error(`CHANGESET_CONFLICT:${conflict}`);
        restore();
        if (this.db.prepare("PRAGMA foreign_key_check").all().length)
          throw new Error("FOREIGN_KEY_VIOLATION");
        this.assertKeys();
        this.db
          .prepare(`UPDATE ${prefix}inbox SET status='applied',error=NULL WHERE id=?`)
          .run(value.id);
        this.db
          .prepare(
            `INSERT INTO ${prefix}heads VALUES (?,?) ON CONFLICT(device) DO UPDATE SET sequence=excluded.sequence`
          )
          .run(value.device, value.sequence);
        this.hooks.beforeApplyCommit?.();
      });
    } catch (error) {
      return blocked(error instanceof Error ? error.message : "APPLY_FAILED");
    } finally {
      this.db.exec("PRAGMA foreign_keys=ON");
    }
    this.notify("remote", [...touched]);
    return reply(true, "APPLIED");
  }
  receiveBytes(bytes: Uint8Array) {
    return encoder(this.receive(bytes));
  }
  acknowledge(bytes: Uint8Array) {
    const value = object(bytes);
    if (typeof value.id !== "string" || typeof value.hash !== "string" || value.applied !== true)
      throw new Error("NOT_APPLIED");
    this.transaction(() => {
      const pending = this.db
        .prepare(`SELECT packet FROM ${prefix}outbox WHERE id=?`)
        .get(value.id as string);
      if (!pending) {
        const sent = this.db
          .prepare(`SELECT hash FROM ${prefix}sent WHERE id=?`)
          .get(value.id as string);
        if (sent?.hash === value.hash) return;
        throw new Error("UNKNOWN_ACKNOWLEDGMENT");
      }
      if (digest(binary(pending, "packet")) !== value.hash)
        throw new Error("ACKNOWLEDGMENT_MISMATCH");
      this.db
        .prepare(`INSERT INTO ${prefix}sent VALUES (?,?)`)
        .run(value.id as string, value.hash as string);
      this.db.prepare(`DELETE FROM ${prefix}outbox WHERE id=?`).run(value.id as string);
    });
  }
  retryInbox() {
    return this.db
      .prepare(`SELECT packet FROM ${prefix}inbox WHERE status<>'applied' ORDER BY device,sequence`)
      .all()
      .map(row => this.receive(binary(row, "packet")));
  }
  migrate(sql: string, nextVersion: number) {
    let catalog: Catalog | undefined;
    this.transaction(() => {
      if (this.pending().length) throw new Error("UNACKNOWLEDGED_LOCAL_CHANGES");
      if (!Number.isSafeInteger(nextVersion) || nextVersion <= this.version)
        throw new Error("INVALID_SCHEMA_VERSION");
      this.db.exec(sql);
      catalog = this.inspect();
      this.assertKeys(catalog);
      this.setState("version", String(nextVersion));
    });
    if (!catalog) throw new Error("MISSING_MIGRATED_SCHEMA");
    this.catalog = catalog;
    this.notify("schema");
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.localListeners.clear();
    this.db.close();
  }
}
