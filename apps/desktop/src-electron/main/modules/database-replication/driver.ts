import Database from "better-sqlite3";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { ReplicaDriver as SharedReplicaDriver } from "@tau/database-replication/driver";
export type { CapturedRow, NativeScalar } from "@tau/database-replication/driver";

export interface ReplicaDriverOptions {
  readonly nativeBinding?: string;
  readonly configure?: (database: Database.Database) => void;
}

const require = createRequire(typeof __filename === "string" ? __filename : import.meta.url);
const { cppdb } = require(
  join(dirname(require.resolve("better-sqlite3/package.json")), "lib/util.js")
) as { cppdb: symbol };

function nativeHandle(database: Database.Database): object {
  const handle: unknown = Reflect.get(database, cppdb);
  if (!handle || typeof handle !== "object") throw new Error("同步数据库句柄不可用");
  return handle;
}

function nativeCommand(database: Database.Database, name: string, input?: unknown): unknown {
  const handle = nativeHandle(database);
  const command: unknown = Reflect.get(handle, "tauSync");
  if (typeof command !== "function") throw new Error("同步原生端口未启用");
  return Reflect.apply(command, handle, [name, input]);
}

const connectionNames = new WeakMap<object, string>();
export function bindDatabaseConnectionName(database: Database.Database, name: string): void {
  connectionNames.set(nativeHandle(database), name);
}
export function databaseConnectionName(database: Database.Database): string {
  return (
    connectionNames.get(nativeHandle(database)) ??
    (database.memory ? database.name : basename(database.name))
  );
}

interface CommitEffects {
  readonly database: Database.Database;
  readonly pending: Map<string, { effect: () => void; publication?: CommitEffectPublication }>;
  readonly wake: () => void;
  scheduled: NodeJS.Immediate | undefined;
  ignoredChanges: bigint;
  publication?: CommitEffectPublication;
}
interface CommitEffectPublication {
  status: "pending" | "published" | "discarded";
}
const commitEffects = new WeakMap<object, CommitEffects>();
const effectTable = "tau_commit_effects";
const effectBatch = 256;
const rawPrepare = (db: Database.Database, sql: string): Database.Statement =>
  Database.prototype.prepare.call(db, sql);
const totalChanges = (db: Database.Database): bigint =>
  rawPrepare(db, "SELECT total_changes()").safeIntegers(true).pluck().get() as bigint;

function effectWrite<T>(state: CommitEffects, body: () => T): T {
  const before = totalChanges(state.database);
  try {
    return body();
  } finally {
    state.ignoredChanges += totalChanges(state.database) - before;
  }
}
function dispatchCommitEffect(effect: () => void) {
  try {
    effect();
  } catch (error) {
    console.error("[database] 提交后通知失败", error);
  }
}

function flushCommitEffects(state: CommitEffects): void {
  const db = state.database;
  if (!db.open) {
    state.pending.clear();
    return;
  }
  if (db.inTransaction) return;
  const exists = rawPrepare(
    db,
    "SELECT 1 FROM temp.sqlite_schema WHERE type='table' AND name=?"
  ).get(effectTable);
  if (!exists) {
    state.pending.clear();
    return;
  }
  const tokens = rawPrepare(db, `SELECT token FROM temp.${effectTable} ORDER BY rowid LIMIT ?`)
    .pluck()
    .all(effectBatch) as string[];
  if (!tokens.length) {
    state.pending.clear();
    return;
  }
  const ready = tokens.filter(token => state.pending.get(token)?.publication?.status !== "pending");
  if (!ready.length) return;
  effectWrite(state, () =>
    rawPrepare(
      db,
      `DELETE FROM temp.${effectTable} WHERE token IN (${ready.map(() => "?").join(",")})`
    ).run(...ready)
  );
  const effects = ready.flatMap(token => {
    const entry = state.pending.get(token);
    state.pending.delete(token);
    return entry && entry.publication?.status !== "discarded" ? [entry.effect] : [];
  });
  if (!rawPrepare(db, `SELECT 1 FROM temp.${effectTable} LIMIT 1`).get()) state.pending.clear();
  for (const effect of effects) {
    if (!db.open) {
      state.pending.clear();
      break;
    }
    dispatchCommitEffect(effect);
  }
  if (tokens.length === effectBatch && db.open) state.wake();
}

function commitEffectState(db: Database.Database): CommitEffects {
  const handle = nativeHandle(db);
  let state = commitEffects.get(handle);
  if (!state) {
    const created: CommitEffects = {
      database: db,
      pending: new Map(),
      scheduled: undefined,
      ignoredChanges: 0n,
      wake() {
        if (created.scheduled || !created.database.open) return;
        created.scheduled = setImmediate(() => {
          created.scheduled = undefined;
          try {
            flushCommitEffects(created);
          } catch (error) {
            console.error("[database] 提交后通知队列读取失败", error);
          }
        });
      },
    };
    nativeCommand(db, "watchCommit", created.wake);
    commitEffects.set(handle, created);
    state = created;
  }
  return state;
}

/** 原生规划缓存的本机提交需等实际主库 CAS 确认后才允许分发。 */
export function holdDatabaseCommitEffects(db: Database.Database): {
  publish(): void;
  discard(): void;
} {
  const state = commitEffectState(db);
  if (state.publication) throw new Error("提交效果已在等待原生确认");
  const publication: CommitEffectPublication = { status: "pending" };
  state.publication = publication;
  const finish = (status: "published" | "discarded") => {
    if (publication.status !== "pending") return;
    publication.status = status;
    if (state.publication === publication) state.publication = undefined;
    state.wake();
  };
  return { publish: () => finish("published"), discard: () => finish("discarded") };
}

/** 回执与原保存点一起回滚；原生 hook 只唤醒，不把提交前回调当作提交证明。 */
export function afterDatabaseCommit(db: Database.Database, effect: () => void): void {
  const known = commitEffects.get(nativeHandle(db));
  if (!db.inTransaction && !known?.publication) {
    dispatchCommitEffect(effect);
    return;
  }
  const state = known ?? commitEffectState(db);
  Database.prototype.exec.call(
    db,
    `CREATE TEMP TABLE IF NOT EXISTS ${effectTable}(token TEXT PRIMARY KEY NOT NULL)`
  );
  const token = randomUUID();
  const queue = state;
  effectWrite(queue, () =>
    rawPrepare(db, `INSERT INTO temp.${effectTable}(token)VALUES(?)`).run(token)
  );
  state.pending.set(token, {
    effect,
    ...(state.publication ? { publication: state.publication } : {}),
  });
}

export function readDatabaseTables<T>(
  database: Database.Database,
  body: () => T
): {
  value: T;
  tables: readonly string[];
} {
  nativeCommand(database, "readStart");
  let tables: unknown;
  let value: T;
  try {
    value = body();
    if (value && typeof value === "object" && typeof Reflect.get(value, "then") === "function")
      throw new Error("读取依赖采集不能跨越异步工作");
  } finally {
    tables = nativeCommand(database, "readEnd");
  }
  if (!Array.isArray(tables) || !tables.every(table => typeof table === "string"))
    throw new Error("读取依赖回执无效");
  return { value, tables };
}

/** Node-API连接与提交效果由桌面宿主持有；SQL复制行为使用共享端口。 */
export class ReplicaDriver extends SharedReplicaDriver {
  constructor(
    readonly options: ReplicaDriverOptions = {},
    input: string | Buffer | Database.Database = ":memory:"
  ) {
    let database: Database.Database;
    if (typeof input === "string" || Buffer.isBuffer(input))
      database = new Database(input, options);
    else {
      if (!input.open || input.inTransaction || options.nativeBinding)
        throw new Error("接管连接要求已打开、空闲且没有替换原生绑定");
      database = input;
    }
    super({
      database,
      command: (name, value) => nativeCommand(database, name, value),
      fork: value =>
        new ReplicaDriver(options, value instanceof Uint8Array ? Buffer.from(value) : value),
      stamp: () =>
        JSON.stringify(
          [
            database.pragma("data_version", { simple: true }),
            database.pragma("schema_version", { simple: true }),
            totalChanges(database) -
              (commitEffects.get(nativeHandle(database))?.ignoredChanges ?? 0n),
          ],
          (_, value: unknown) => (typeof value === "bigint" ? String(value) : value)
        ),
      readTables: body => readDatabaseTables(database, body),
    });
    options.configure?.(database);
  }
}
