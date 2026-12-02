import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const fixtureSql = readFileSync(
  fileURLToPath(new URL("fixture.sql", import.meta.url)),
  "utf8"
);
export const factTables = [
  "parent",
  "child",
  "fact_event",
  "composite",
  "typed",
  "swapping",
  "cycle",
];
export const profile = createHash("sha256").update(fixtureSql).digest("hex");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const quote = name => `"${name.replaceAll('"', '""')}"`;
const rowKey = row =>
  JSON.stringify(
    [
      row.table,
      row.primaryKey.flatMap((pk, index) =>
        pk ? [row.operation === "insert" ? row.newValues[index] : row.oldValues[index]] : []
      ),
    ],
    (_, value) => (typeof value === "bigint" ? { integer: String(value) } : value)
  );

export function canonicalRows(rows) {
  const value = input =>
    input === undefined
      ? { kind: "missing" }
      : input === null
        ? { kind: "null" }
        : typeof input === "bigint"
          ? { kind: "integer", value: String(input) }
          : typeof input === "number"
            ? { kind: "real", value: input }
            : typeof input === "string"
              ? { kind: "text", value: input }
              : { kind: "blob", value: [...input] };
  return rows
    .map(row => ({
      ...row,
      oldValues: row.oldValues.map(value),
      newValues: row.newValues.map(value),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

class ApplyFailure extends Error {
  constructor(result) {
    super(`Native apply failed: ${result.status}`);
    this.result = result;
  }
}

// B0 owns only temporary databases; it is not registered in the product's connection factory.
export class NativeReplica {
  constructor(Database, cppdb, binding, filename = ":memory:", initialize = true) {
    this.db = new Database(filename, { nativeBinding: binding });
    this.db.defaultSafeIntegers();
    this.native = (command, value) => this.db[cppdb].tauSync(command, value);
    this.mode = 0;
    this.depth = 0;
    this.notices = [];
    this.db.function("tau_replica_mode", () => this.mode);
    this.db.pragma("foreign_keys = ON");
    if (initialize) this.db.exec(fixtureSql);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS _b0_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO _b0_revision VALUES(1,0);
      CREATE TABLE IF NOT EXISTS _b0_outbox(id TEXT PRIMARY KEY,payload BLOB NOT NULL,hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS _b0_inbox(id TEXT PRIMARY KEY,payload BLOB NOT NULL,hash TEXT NOT NULL,profile TEXT NOT NULL,state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS _b0_receipts(id TEXT PRIMARY KEY,hash TEXT NOT NULL);
    `);
    this.revisionStatement = this.db
      .prepare("SELECT revision FROM _b0_revision WHERE id=1")
      .pluck();
  }

  get revision() {
    return this.revisionStatement.get();
  }
  inspect(bytes) {
    return this.native("inspect", bytes);
  }

  write(body, id = randomUUID(), fault) {
    if (this.depth) return this.db.transaction(body)();
    let batch;
    const result = this.db.transaction(() => {
      this.depth++;
      this.native("start", factTables);
      try {
        const value = body();
        if (value && typeof value.then === "function")
          throw new TypeError("Native transaction callbacks must be synchronous");
        fault?.("afterRows");
        const payload = this.native("take");
        if (this.inspect(payload).length) {
          batch = { id, payload, hash: digest(payload), profile };
          this.db.prepare("INSERT INTO _b0_outbox VALUES(?,?,?)").run(id, payload, batch.hash);
          this.db.prepare("UPDATE _b0_revision SET revision=revision+1 WHERE id=1").run();
        }
        fault?.("beforeCommit");
        return value;
      } finally {
        this.native("stop");
        this.depth--;
      }
    })();
    if (batch) this.notices.push(this.inspect(batch.payload).map(row => row.table));
    return { result, batch };
  }

  receive(batch) {
    assert.equal(digest(batch.payload), batch.hash, "damaged bytes must not enter the inbox");
    this.db
      .prepare("INSERT OR IGNORE INTO _b0_inbox VALUES(?,?,?,?,?)")
      .run(batch.id, batch.payload, batch.hash, batch.profile, "pending");
    const stored = this.db.prepare("SELECT hash,profile FROM _b0_inbox WHERE id=?").get(batch.id);
    assert.equal(stored.hash, batch.hash, "one batch identity cannot refer to different bytes");
    assert.equal(stored.profile, batch.profile, "one batch identity cannot change its profile");
  }

  prepare(id) {
    const input = this.db.prepare("SELECT * FROM _b0_inbox WHERE id=?").get(id);
    assert.ok(input, "receive must persist input before preparation");
    return { input, revision: this.revision };
  }

  apply(plan, fault) {
    const { input } = plan;
    if (input.profile !== profile) return { status: "versionRequired" };
    const rows = this.inspect(input.payload);
    for (const row of rows) {
      assert.ok(factTables.includes(row.table), "undeclared tables cannot be silently skipped");
      const columns = this.db.prepare(`PRAGMA table_info(${quote(row.table)})`).all();
      assert.equal(columns.length, row.primaryKey.length, "shape mismatch must fail closed");
      assert.deepEqual(
        columns.map(column => column.pk !== 0n),
        row.primaryKey,
        "primary keys must match"
      );
      assert.ok(row.primaryKey.some(Boolean), "every replicated table needs a primary key");
    }
    let committed = false;
    try {
      const status = this.db.transaction(() => {
        const receipt = this.db.prepare("SELECT hash FROM _b0_receipts WHERE id=?").get(input.id);
        if (receipt) {
          assert.equal(receipt.hash, input.hash);
          return "duplicate";
        }
        if (this.revision !== plan.revision) return "stale";
        this.mode = 1;
        this.native("start", factTables);
        try {
          const result = this.native("apply", input.payload);
          if (result.status !== 0) throw new ApplyFailure(result);
          const actual = this.inspect(this.native("take"));
          const allowed = new Map(rows.map(row => [rowKey(row), row]));
          for (const row of actual) {
            const expected = allowed.get(rowKey(row));
            assert.ok(expected, "unplanned fact side effects must abort the receive transaction");
            assert.equal(
              row.operation,
              expected.operation,
              "apply may not change the planned operation"
            );
            for (let column = 0; column < row.newValues.length; column++) {
              if (row.newValues[column] !== undefined)
                assert.deepEqual(
                  row.newValues[column],
                  expected.newValues[column],
                  "trigger side effects must not rewrite planned values"
                );
            }
          }
          fault?.("afterRows");
          this.db.prepare("INSERT INTO _b0_receipts VALUES(?,?)").run(input.id, input.hash);
          this.db.prepare("UPDATE _b0_inbox SET state='applied' WHERE id=?").run(input.id);
          this.db.prepare("UPDATE _b0_revision SET revision=revision+1 WHERE id=1").run();
          fault?.("beforeCommit");
          committed = true;
          return "applied";
        } finally {
          this.native("stop");
          this.mode = 0;
        }
      })();
      if (committed) this.notices.push(rows.map(row => row.table));
      return { status };
    } catch (error) {
      this.db.prepare("UPDATE _b0_inbox SET state='conflict' WHERE id=?").run(input.id);
      if (!(error instanceof ApplyFailure)) throw error;
      return { status: "conflict", native: error.result };
    }
  }

  query(body) {
    this.native("readStart");
    try {
      return { value: body(), dependencies: this.native("readEnd") };
    } catch (error) {
      this.native("readEnd");
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
