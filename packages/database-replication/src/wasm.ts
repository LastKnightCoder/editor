import sqlite3InitModule, {
  type Sqlite3Static,
  type PreparedStatement,
  type SqlValue,
} from "@sqlite.org/sqlite-wasm";
import type Database from "better-sqlite3";
import { Buffer } from "./bytes";
import { ReplicaDriver, type CapturedRow, type NativeScalar } from "./driver";
import { standaloneImage } from "./physical";

type RawText = {
  sqlite3_column_text(statement: number, column: number): number;
  sqlite3_value_text(value: number): number;
};

/** WASM只持有隔离规划映像；用户库由宿主的耐久原生事务负责。 */
export class WasmReplicaRuntime {
  private constructor(readonly sqlite: Sqlite3Static) {}
  static async create(options: { wasmUrl?: string } = {}): Promise<WasmReplicaRuntime> {
    const initialize = sqlite3InitModule as (options?: {
      locateFile(path: string): string;
    }) => Promise<Sqlite3Static>;
    const sqlite = await initialize(
      options.wasmUrl
        ? {
            locateFile: path => {
              if (path !== "sqlite3.wasm") throw new Error("SQLite WASM资源路径无效");
              return options.wasmUrl ?? path;
            },
          }
        : undefined
    );
    if (
      !sqlite.capi.sqlite3session_create ||
      !sqlite.capi.sqlite3changeset_apply_v2 ||
      !sqlite.capi.sqlite3_deserialize
    )
      throw new Error("SQLite WASM缺少复制所需能力");
    return new WasmReplicaRuntime(sqlite);
  }
  open(image?: Uint8Array): ReplicaDriver {
    const database = new WasmDatabase(this, image);
    return new ReplicaDriver({
      // 窄适配面遵循SQL引擎现有同步连接契约，额外宿主API不在WASM开放。
      database: database as Database.Database,
      command: (name, value) => database.command(name, value),
      fork: value => {
        if (typeof value === "string" && value !== ":memory:")
          throw new Error("WASM规划不能打开主机文件");
        return this.open(value instanceof Uint8Array ? value : undefined);
      },
      stamp: () => database.stamp(),
      readTables: () => {
        throw new Error("WASM规划不提供宿主查询依赖采集");
      },
    });
  }
}

class WasmDatabase {
  readonly handle: InstanceType<Sqlite3Static["oo1"]["DB"]>;
  readonly name = ":memory:";
  readonly memory = true;
  readonly readonly = false;
  readonly betterSqlite3 = false;
  private safe = true;
  private depth = 0;
  private session = 0;
  private delta = 0;
  constructor(
    private readonly runtime: WasmReplicaRuntime,
    image?: Uint8Array
  ) {
    this.handle = new runtime.sqlite.oo1.DB(":memory:", "c");
    if (image) {
      const standalone = standaloneImage(image);
      if (
        new DataView(standalone.buffer, standalone.byteOffset, standalone.byteLength).getUint32(
          56,
          false
        ) !== 1
      ) {
        this.handle.close();
        throw new Error("当前SQLite WASM仅接纳UTF-8规划映像，原库保留");
      }
      try {
        this.deserialize("main", standalone, false);
      } catch (error) {
        this.handle.close();
        throw error;
      }
    }
  }
  private get sqlite() {
    return this.runtime.sqlite;
  }
  private get capi() {
    return this.sqlite.capi;
  }
  private get wasm() {
    return this.sqlite.wasm;
  }
  private get pointer(): number {
    const pointer = this.handle.pointer;
    if (!pointer) throw new Error("WASM规划连接已关闭");
    return pointer;
  }
  get open(): boolean {
    return Boolean(this.handle.pointer);
  }
  get inTransaction(): boolean {
    return this.capi.sqlite3_get_autocommit(this.pointer) === 0;
  }
  defaultSafeIntegers(value = true) {
    this.safe = value;
    return this;
  }
  aggregate(): never {
    throw new Error("WASM复制规划不开放聚合扩展");
  }
  loadExtension(): never {
    throw new Error("WASM复制规划不加载宿主扩展");
  }
  backup(): never {
    throw new Error("WASM复制规划不写宿主文件");
  }
  table(): never {
    throw new Error("WASM复制规划不注册外部虚拟表");
  }
  unsafeMode(): never {
    throw new Error("WASM复制规划不启用unsafe模式");
  }
  exec(sql: string) {
    this.handle.exec(sql);
    return this;
  }
  prepare(sql: string): Database.Statement {
    return new WasmStatement(this, sql, this.safe) as Database.Statement;
  }
  pragma(sql: string, options?: { simple?: boolean }): unknown {
    // 官方构建省略UTF-16，encoding pragma无行；输入映像已明确核验为UTF-8。
    if (sql.trim().toLowerCase() === "encoding")
      return options?.simple ? "UTF-8" : [{ encoding: "UTF-8" }];
    const statement = this.prepare(`PRAGMA ${sql}`);
    return options?.simple ? statement.pluck().get() : statement.all();
  }
  function(name: string, fn: (...values: NativeScalar[]) => NativeScalar) {
    this.handle.createFunction(name, (_context, ...values) =>
      fn(
        ...(values.map(value =>
          value instanceof Uint8Array ? Buffer.from(value) : value
        ) as NativeScalar[])
      )
    );
    return this;
  }
  transaction<T, A extends unknown[]>(body: (...args: A) => T) {
    const run =
      (behavior: string) =>
      (...args: A): T => {
        const nested = this.inTransaction,
          savepoint = `replica_wasm_${++this.depth}`;
        this.exec(nested ? `SAVEPOINT ${savepoint}` : `BEGIN ${behavior}`);
        try {
          const result = body(...args);
          if (
            result &&
            typeof result === "object" &&
            typeof Reflect.get(result, "then") === "function"
          )
            throw new Error("WASM事务不能等待异步工作");
          this.exec(nested ? `RELEASE ${savepoint}` : "COMMIT");
          return result;
        } catch (error) {
          if (this.inTransaction)
            this.exec(nested ? `ROLLBACK TO ${savepoint};RELEASE ${savepoint}` : "ROLLBACK");
          throw error;
        } finally {
          this.depth--;
        }
      };
    const deferred = run("DEFERRED");
    return Object.assign(deferred, {
      default: deferred,
      deferred,
      immediate: run("IMMEDIATE"),
      exclusive: run("EXCLUSIVE"),
    });
  }
  private check(status: number) {
    if (status !== this.capi.SQLITE_OK)
      throw new Error(`SQLite WASM失败(${status}): ${this.capi.sqlite3_errmsg(this.pointer)}`);
  }
  private input<T>(bytes: Uint8Array, body: (pointer: number) => T): T {
    const pointer = this.wasm.alloc(Math.max(1, bytes.length));
    this.wasm.heap8u().set(bytes, pointer);
    try {
      return body(pointer);
    } finally {
      this.wasm.dealloc(pointer);
    }
  }
  private deserialize(schema: string, bytes: Uint8Array, readonly: boolean) {
    const pointer = this.capi.sqlite3_malloc64(BigInt(bytes.length));
    if (!pointer) throw new Error("WASM规划映像分配失败");
    this.wasm.heap8u().set(bytes, pointer);
    const flags =
      this.capi.SQLITE_DESERIALIZE_FREEONCLOSE |
      (readonly ? this.capi.SQLITE_DESERIALIZE_READONLY : this.capi.SQLITE_DESERIALIZE_RESIZEABLE);
    const status = this.capi.sqlite3_deserialize(
      this.pointer,
      schema,
      pointer,
      bytes.length,
      bytes.length,
      flags
    );
    if (status !== this.capi.SQLITE_OK) {
      this.capi.sqlite3_free(pointer);
      this.check(status);
    }
  }
  serialize(): Buffer {
    const size = this.wasm.alloc(8);
    let pointer = 0;
    try {
      this.wasm.poke64(size, 0n);
      pointer = this.capi.sqlite3_serialize(this.pointer, "main", size, 0);
      const length = Number(this.wasm.peek64(size));
      if (!pointer || !Number.isSafeInteger(length) || length < 100 || length > 256 * 1024 * 1024)
        throw new Error("WASM规划映像大小无效");
      return Buffer.from(this.wasm.heap8u().subarray(pointer, pointer + length));
    } finally {
      if (pointer) this.capi.sqlite3_free(pointer);
      this.wasm.dealloc(size);
    }
  }
  stamp() {
    return JSON.stringify(
      [
        this.pragma("data_version", { simple: true }),
        this.pragma("schema_version", { simple: true }),
        this.capi.sqlite3_total_changes64(this.pointer),
      ],
      (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value)
    );
  }
  private start(tables: readonly string[]): number {
    const output = this.wasm.alloc(4);
    let session = 0;
    try {
      this.wasm.pokePtr(output, 0);
      this.check(this.capi.sqlite3session_create(this.pointer, "main", output));
      session = this.wasm.peekPtr(output);
      for (const table of tables) this.check(this.capi.sqlite3session_attach(session, table));
      return session;
    } catch (error) {
      if (session) this.capi.sqlite3session_delete(session);
      throw error;
    } finally {
      this.wasm.dealloc(output);
    }
  }
  private take(session: number): Buffer {
    if (!session) throw new Error("WASM捕获尚未开始");
    const output = this.wasm.alloc(8);
    let pointer = 0;
    try {
      this.wasm.pokePtr(output + 4, 0);
      this.check(this.capi.sqlite3session_changeset(session, output, output + 4));
      pointer = this.wasm.peekPtr(output + 4);
      const length = this.wasm.peek32(output);
      return Buffer.from(this.wasm.heap8u().subarray(pointer, pointer + length));
    } finally {
      if (pointer) this.capi.sqlite3_free(pointer);
      this.wasm.dealloc(output);
    }
  }
  private value(pointer: number): NativeScalar | undefined {
    if (!pointer) return undefined;
    switch (this.capi.sqlite3_value_type(pointer)) {
      case this.capi.SQLITE_NULL:
        return null;
      case this.capi.SQLITE_INTEGER:
        return this.capi.sqlite3_value_int64(pointer);
      case this.capi.SQLITE_FLOAT:
        return this.capi.sqlite3_value_double(pointer);
      case this.capi.SQLITE_BLOB: {
        const data = this.capi.sqlite3_value_blob(pointer),
          length = this.capi.sqlite3_value_bytes(pointer);
        return Buffer.from(this.wasm.heap8u().subarray(data, data + length));
      }
      case this.capi.SQLITE_TEXT: {
        const data = (this.wasm.exports as RawText).sqlite3_value_text(pointer),
          length = this.capi.sqlite3_value_bytes(pointer);
        return new TextDecoder().decode(this.wasm.heap8u().subarray(data, data + length));
      }
      default:
        throw new Error("WASM changeset值类型无效");
    }
  }
  private inspect(bytes: Uint8Array): CapturedRow[] {
    return this.input(bytes, input => {
      const output = this.wasm.alloc(28);
      let iterator = 0;
      try {
        this.check(this.capi.sqlite3changeset_start(output, bytes.length, input));
        iterator = this.wasm.peekPtr(output);
        const rows: CapturedRow[] = [];
        for (;;) {
          const status = this.capi.sqlite3changeset_next(iterator);
          if (status === this.capi.SQLITE_DONE) break;
          if (status !== this.capi.SQLITE_ROW) this.check(status);
          this.check(
            this.capi.sqlite3changeset_op(
              iterator,
              output + 4,
              output + 8,
              output + 12,
              output + 16
            )
          );
          this.check(this.capi.sqlite3changeset_pk(iterator, output + 20, output + 24));
          const table = this.wasm.cstrToJs(this.wasm.peekPtr(output + 4)),
            count = this.wasm.peek32(output + 8),
            operation = this.wasm.peek32(output + 12),
            keys = this.wasm.peekPtr(output + 20);
          const oldValues: (NativeScalar | undefined)[] = [],
            newValues: (NativeScalar | undefined)[] = [];
          for (let column = 0; column < count; column++) {
            for (const [values, read, present] of [
              [oldValues, this.capi.sqlite3changeset_old, operation !== this.capi.SQLITE_INSERT],
              [newValues, this.capi.sqlite3changeset_new, operation !== this.capi.SQLITE_DELETE],
            ] as const) {
              if (!present) values.push(undefined);
              else {
                this.check(read(iterator, column, output + 24));
                values.push(this.value(this.wasm.peekPtr(output + 24)));
              }
            }
          }
          if (!table) throw new Error("WASM changeset表名无效");
          rows.push({
            table,
            operation:
              operation === this.capi.SQLITE_INSERT
                ? "insert"
                : operation === this.capi.SQLITE_UPDATE
                  ? "update"
                  : "delete",
            indirect: this.wasm.peek32(output + 16) !== 0,
            primaryKey: Array.from(
              this.wasm.heap8u().subarray(keys, keys + count),
              value => value !== 0
            ),
            oldValues,
            newValues,
          });
        }
        return rows;
      } finally {
        if (iterator) this.capi.sqlite3changeset_finalize(iterator);
        this.wasm.dealloc(output);
      }
    });
  }
  private apply(bytes: Uint8Array, captured: boolean): { status: number } {
    if (!this.inTransaction) throw new Error("WASM应用变化要求外层事务");
    const state = this.wasm.alloc(4);
    try {
      this.check(
        this.capi.sqlite3_db_config(
          this.pointer,
          this.capi.SQLITE_DBCONFIG_ENABLE_TRIGGER,
          -1,
          state
        )
      );
      const triggers = this.wasm.peek32(state);
      if (captured)
        this.check(
          this.capi.sqlite3_db_config(this.pointer, this.capi.SQLITE_DBCONFIG_ENABLE_TRIGGER, 0)
        );
      try {
        return this.input(bytes, pointer => ({
          status: this.capi.sqlite3changeset_apply_v2(
            this.pointer,
            bytes.length,
            pointer,
            0,
            () => this.capi.SQLITE_CHANGESET_ABORT,
            0,
            0,
            0,
            0x0008
          ),
        }));
      } finally {
        if (captured)
          this.check(
            this.capi.sqlite3_db_config(
              this.pointer,
              this.capi.SQLITE_DBCONFIG_ENABLE_TRIGGER,
              triggers
            )
          );
      }
    } finally {
      this.wasm.dealloc(state);
    }
  }
  private diff(request: { before: Uint8Array; tables: readonly string[] }): Buffer {
    if (this.session) throw new Error("WASM差量要求空闲捕获端口");
    this.exec("ATTACH ':memory:' AS replica_before");
    let session = 0;
    try {
      this.deserialize("replica_before", standaloneImage(request.before), true);
      session = this.start(request.tables);
      for (const table of request.tables)
        this.check(this.capi.sqlite3session_diff(session, "replica_before", table, 0));
      return this.take(session);
    } finally {
      if (session) this.capi.sqlite3session_delete(session);
      this.exec("DETACH replica_before");
    }
  }
  command(name: string, input?: unknown): unknown {
    switch (name) {
      case "start":
      case "startDelta": {
        if (!Array.isArray(input) || input.some(value => typeof value !== "string"))
          throw new Error("WASM捕获表清单无效");
        if (name === "start") {
          if (this.session) throw new Error("WASM捕获已开始");
          this.session = this.start(input);
        } else {
          if (this.delta) throw new Error("WASM元数据捕获已开始");
          this.delta = this.start(input);
        }
        return;
      }
      case "stop":
        if (this.session) this.capi.sqlite3session_delete(this.session);
        this.session = 0;
        return;
      case "stopDelta":
        if (this.delta) this.capi.sqlite3session_delete(this.delta);
        this.delta = 0;
        return;
      case "take":
        return this.take(this.session);
      case "takeDelta":
        return this.take(this.delta);
      case "inspect":
        if (input instanceof Uint8Array) return this.inspect(input);
        break;
      case "apply":
      case "applyCaptured":
        if (input instanceof Uint8Array) return this.apply(input, name === "applyCaptured");
        break;
      case "diff": {
        if (!input || typeof input !== "object") break;
        const before = Reflect.get(input, "before"),
          tables = Reflect.get(input, "tables");
        if (
          before instanceof Uint8Array &&
          Array.isArray(tables) &&
          tables.every(value => typeof value === "string")
        )
          return this.diff({ before, tables });
        break;
      }
    }
    throw new Error(`WASM复制调用无效: ${name}`);
  }
  close() {
    this.command("stop");
    this.command("stopDelta");
    this.handle.close();
    return this;
  }
  column(statement: PreparedStatement, index: number, safe: boolean): NativeScalar {
    const pointer = statement.pointer;
    if (!pointer) throw new Error("WASM语句已结束");
    switch (this.capi.sqlite3_column_type(pointer, index)) {
      case this.capi.SQLITE_NULL:
        return null;
      case this.capi.SQLITE_INTEGER: {
        const value = this.capi.sqlite3_column_int64(pointer, index);
        return safe ? value : Number(value);
      }
      case this.capi.SQLITE_FLOAT:
        return this.capi.sqlite3_column_double(pointer, index);
      case this.capi.SQLITE_BLOB: {
        const data = this.capi.sqlite3_column_blob(pointer, index),
          length = this.capi.sqlite3_column_bytes(pointer, index);
        return Buffer.from(this.wasm.heap8u().subarray(data, data + length));
      }
      case this.capi.SQLITE_TEXT: {
        const data = (this.wasm.exports as RawText).sqlite3_column_text(pointer, index),
          length = this.capi.sqlite3_column_bytes(pointer, index);
        return new TextDecoder().decode(this.wasm.heap8u().subarray(data, data + length));
      }
      default:
        throw new Error("WASM列类型无效");
    }
  }
  changes(): bigint {
    return this.capi.sqlite3_changes64(this.pointer);
  }
  lastInsert(): bigint {
    return this.capi.sqlite3_last_insert_rowid(this.pointer);
  }
  statementReadonly(statement: PreparedStatement): boolean {
    const pointer = statement.pointer;
    if (!pointer) throw new Error("WASM语句已结束");
    return this.capi.sqlite3_stmt_readonly(pointer) !== 0;
  }
  bindReal(statement: PreparedStatement, index: number, value: number): void {
    const pointer = statement.pointer;
    if (!pointer) throw new Error("WASM语句已结束");
    this.check(this.capi.sqlite3_bind_double(pointer, index, value));
  }
}

class WasmStatement {
  private rawMode = false;
  private pluckMode = false;
  constructor(
    readonly database: WasmDatabase,
    private readonly sql: string,
    private safe: boolean
  ) {}
  get source() {
    return this.sql;
  }
  get reader() {
    const statement = this.database.handle.prepare(this.sql);
    try {
      return statement.columnCount > 0;
    } finally {
      statement.finalize();
    }
  }
  get readonly() {
    const statement = this.database.handle.prepare(this.sql);
    try {
      return this.database.statementReadonly(statement);
    } finally {
      statement.finalize();
    }
  }
  get busy() {
    return false;
  }
  expand(): never {
    throw new Error("WASM规划不使用expand行格式");
  }
  bind(): never {
    throw new Error("WASM规划按执行绑定参数");
  }
  columns() {
    const statement = this.database.handle.prepare(this.sql);
    try {
      return statement
        .getColumnNames()
        .map(name => ({ name, column: null, table: null, database: null, type: null }));
    } finally {
      statement.finalize();
    }
  }
  safeIntegers(value = true) {
    this.safe = value;
    return this;
  }
  raw(value = true) {
    this.rawMode = value;
    this.pluckMode = false;
    return this;
  }
  pluck(value = true) {
    this.pluckMode = value;
    this.rawMode = false;
    return this;
  }
  private prepared(args: unknown[]): PreparedStatement {
    const statement = this.database.handle.prepare(this.sql);
    try {
      const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
      for (let index = 0; index < values.length; index++) {
        const value: unknown = values[index];
        if (
          value !== null &&
          typeof value !== "string" &&
          typeof value !== "number" &&
          typeof value !== "bigint" &&
          !(value instanceof Uint8Array)
        )
          throw new Error("WASM SQL绑定类型无效");
        // NativeScalar用bigint表达INTEGER，number即使无小数也必须保留REAL类型。
        if (typeof value === "number") this.database.bindReal(statement, index + 1, value);
        else statement.bind(index + 1, value as SqlValue);
      }
      return statement;
    } catch (error) {
      statement.finalize();
      throw error;
    }
  }
  *iterate(...args: unknown[]): Generator<unknown> {
    const statement = this.prepared(args);
    try {
      let names: string[] | undefined;
      while (statement.step()) {
        names ??= statement.getColumnNames();
        const values = names.map((_name, index) =>
          this.database.column(statement, index, this.safe)
        );
        yield this.pluckMode
          ? values[0]
          : this.rawMode
            ? values
            : Object.fromEntries(names.map((name, index) => [name, values[index]]));
      }
    } finally {
      statement.finalize();
    }
  }
  all(...args: unknown[]): unknown[] {
    return [...this.iterate(...args)];
  }
  get(...args: unknown[]): unknown {
    const rows = this.iterate(...args);
    try {
      return rows.next().value;
    } finally {
      rows.return(undefined);
    }
  }
  run(...args: unknown[]) {
    const statement = this.prepared(args);
    try {
      while (statement.step()) {
        /* drain RETURNING rows before reporting commit facts */
      }
      return {
        changes: Number(this.database.changes()),
        lastInsertRowid: this.safe
          ? this.database.lastInsert()
          : Number(this.database.lastInsert()),
      };
    } finally {
      statement.finalize();
    }
  }
}
