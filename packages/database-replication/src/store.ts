import { Buffer } from "./bytes";
import { createHash, randomUUID } from "./crypto";
import type Database from "better-sqlite3";
import metadataSql from "@tau/db-schema/schema/main/54_replication.sql?raw";
import {
  appendLocalReplicaEvent,
  canonicalJson,
  compileReplicationProfile,
  decodeReplicaCheckpoint,
  decodeReplicaEvent,
  encodeReplicaCheckpoint,
  encodeReplicaEvent,
  MAX_COUNTER,
  readLogicalRows,
  reconcileReplicaEvents,
  replicaEventId,
  replicationTable,
  referenceKey,
  sqlValue,
  normalizeJsonSql,
  UnsupportedReplicaProtocol,
  replicaMetadataPolicies,
  readReplicaPublicationGroup,
  readReplicaPublicationFrame,
  wrapReplicaPublicationFrame,
} from "@tau/db-schema/replication";
import type {
  EventOutcome,
  LogicalRow,
  MergePlan,
  ReplicaCodecs,
  ReplicaCheckpoint,
  ReplicaCheckpointSource,
  ReplicaDecodeLimits,
  ReplicaEvent,
  ReplicationProfile,
  TablePolicy,
  ReplicaPublicationGroup,
} from "@tau/db-schema/replication";
import { normalizeCapture, bootstrapRows } from "./capture";
import { quoteIdentifier, readReplicationCatalog } from "./catalog";
import { ReplicaDriver, type CapturedRow } from "./driver";
import { ReplicaRows, ROW_STORAGE_FORMAT } from "./rows";
import { validateReplicaHierarchies } from "./hierarchy";
import { validateReplicaSlotKeys } from "./slot-keys";
import { validateReplicaUniqueKeys } from "./unique-keys";
import { ReplicaProjections, type ReplicaProjectorFactory } from "./projections";
import { CodecRowAdmissions, codecAdmissionChanges } from "./codec-admissions";
import { ReplicaCascades } from "./cascade-install";
import { createFactMirror, syncFactSequences } from "./fact-mirror";
import { ReplicaConstraintPlanner } from "./constraint-planner";
import {
  ChunkedBlobVerifier,
  chunkedBlobPublicationPolicy,
  combineChunkedPublicationPolicy,
  CHUNKED_SCOPE_PREFIX,
} from "./chunked-blobs";
import { readReplicaInputs } from "./inputs";
import { readReplicaFramePage, type ReplicaFramePage } from "./frame-pages";
import { readReplicaBacklog, replicaBacklogSql, type ReplicaBacklog } from "./backlog";
import { ReplicaEventWindow, type EventWindowLimits } from "./event-window";
import {
  ReplicaPublicationQueue,
  type ReplicaPublicationPolicy,
  type PublicationFlushResult,
} from "./publication-queue";
import {
  buildDesiredDatabase,
  bindValue,
  persistBindings,
  PhysicalRows,
  readBindings,
  standaloneImage,
  validateImplicitReferences,
  type IdentityBinding,
} from "./physical";

interface LocalState {
  source_id: string;
  epoch: string;
  profile_hash: string;
  actor_id: string;
  next_sequence: bigint;
  lamport: bigint;
  revision: bigint;
  checkpoint: Buffer;
  materialized: Buffer;
}
export interface ReplicaConfiguration {
  readonly source: string;
  readonly epoch: string;
  readonly actor: string;
}
export interface ReplicaCommitted {
  readonly origin: "local" | "remote";
  readonly tables: readonly string[];
  readonly revision: string;
}
export interface PreparedReplicaPlan {
  readonly prepared: true;
}
export interface ReplicaStoreOptions {
  readonly projector?: ReplicaProjectorFactory;
  readonly eventWindow?: false | EventWindowLimits;
  readonly publicationPolicy?: (
    database: Database.Database,
    profile: ReplicationProfile
  ) => ReplicaPublicationPolicy;
}
class EventWindowFallback extends Error {}
class PublicationConflict extends Error {}
interface PreparedData {
  readonly stamp: string;
  readonly revision: bigint;
  readonly plan: MergePlan;
  readonly bindings: readonly IdentityBinding[];
  readonly changeset: Buffer;
  readonly rowsChanged: boolean;
  readonly outcomesChanged: boolean;
  readonly scope: ReadonlySet<string>;
  readonly window?: ReplicaEventWindow;
  readonly windowed: boolean;
}

const digest = async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sameBytes = (left: Uint8Array, right: Uint8Array) =>
  Buffer.from(left).equals(Buffer.from(right));
const increment = (value: bigint) => {
  if (value >= MAX_COUNTER) throw new Error("复制逻辑时钟耗尽");
  return value + 1n;
};
const defaultLimits: ReplicaDecodeLimits = {
  maxBytes: 16 * 1024 * 1024,
  maxMutations: 100000,
  maxDependencies: 100000,
};

export class ReplicaStore {
  readonly #admissions: CodecRowAdmissions;
  readonly #projections: ReplicaProjections;
  readonly #cascades: ReplicaCascades;
  get cascadeTables() {
    return this.#cascades.tables;
  }
  get projectionTables() {
    return this.#projections.tables;
  }
  readonly #prepared = new WeakMap<PreparedReplicaPlan, PreparedData>();
  readonly #listeners = new Set<(change: ReplicaCommitted) => void>();
  #depth = 0;
  #reconciledStamp: string | undefined;
  #verifiedFactsStamp: string | undefined;
  #factMirror: ReplicaDriver | undefined;
  #eventWindow: ReplicaEventWindow | undefined;
  #publicationReplayRequired = true;
  readonly #publicationQueue: ReplicaPublicationQueue | undefined;
  readonly #publicationPolicy: ReplicaPublicationPolicy | undefined;
  readonly #chunkedBlobs: ChunkedBlobVerifier;
  #replay = {
    mode: "full" as "full" | "append" | "window",
    events: 0,
    fallbacks: 0,
    windowCommits: 0,
  };
  get replayDiagnostics() {
    return {
      ...this.#replay,
      retainedTransactions: this.#eventWindow?.retainedTransactions ?? 0,
      estimatedBytes: this.#eventWindow?.estimatedBytes ?? 0,
    };
  }
  private readonly rowStorage: ReplicaRows;
  private constructor(
    readonly driver: ReplicaDriver,
    readonly profile: ReplicationProfile,
    readonly configuration: ReplicaConfiguration,
    readonly limits: ReplicaDecodeLimits,
    readonly codecs: ReplicaCodecs,
    options: ReplicaStoreOptions,
    policies: Readonly<Record<string, TablePolicy>>
  ) {
    this.#admissions = new CodecRowAdmissions(driver.db, profile, codecs);
    this.rowStorage = new ReplicaRows(driver.db, profile);
    this.#projections = new ReplicaProjections(driver, profile, policies, options.projector);
    this.#cascades = new ReplicaCascades(driver, profile);
    this.#chunkedBlobs = new ChunkedBlobVerifier(driver.db, profile);
    const publicationPolicy = combineChunkedPublicationPolicy(
      chunkedBlobPublicationPolicy(driver.db, this.#chunkedBlobs),
      options.publicationPolicy?.(driver.db, profile)
    );
    this.#publicationPolicy = publicationPolicy;
    this.#publicationQueue =
      publicationPolicy &&
      new ReplicaPublicationQueue(driver.db, publicationPolicy, group =>
        this.recordPublication(group)
      );
    this.#eventWindow =
      options.eventWindow === false ? undefined : new ReplicaEventWindow(options.eventWindow);
  }

  static async open(
    driver: ReplicaDriver,
    configuration: ReplicaConfiguration,
    policies: Readonly<Record<string, TablePolicy>> = {},
    checkpoint?: ReplicaCheckpoint | ReplicaCheckpointSource,
    limits = defaultLimits,
    codecs: ReplicaCodecs = {},
    options: ReplicaStoreOptions = {}
  ): Promise<ReplicaStore> {
    if (
      !configuration.source ||
      !configuration.epoch ||
      !configuration.actor ||
      configuration.actor.includes("#")
    )
      throw new Error("复制会话标识无效");
    driver.db.exec(metadataSql);
    if (
      driver.db
        .prepare("SELECT active FROM replica_install_context WHERE id='main'")
        .pluck()
        .get() !== 0n
    )
      throw new Error("复制安装作用域尚未结束，原资料保留");
    const declaredPolicies = { ...policies, ...replicaMetadataPolicies };
    const profile = await compileReplicationProfile(
      readReplicationCatalog(driver.db),
      declaredPolicies,
      digest
    );
    for (const table of profile.tables)
      for (const field of table.fields)
        if (
          field.codec &&
          (!codecs[field.codec] || (field.codecReferences && !codecs[field.codec]?.references))
        )
          throw new Error(`复制合并类型未装配: ${field.codec}`);
    const store = new ReplicaStore(
      driver,
      profile,
      configuration,
      limits,
      codecs,
      options,
      declaredPolicies
    );
    const existing = store.stateOrNull();
    if (existing) {
      if (
        driver.db.prepare("SELECT 1 FROM replica_publication_pending LIMIT 1").get() &&
        (!store.#publicationPolicy ||
          (!options.publicationPolicy &&
            driver.db
              .prepare(
                "SELECT 1 FROM replica_publication_links WHERE kind='scope' AND substr(link_key,1,?)<>? LIMIT 1"
              )
              .get(CHUNKED_SCOPE_PREFIX.length, CHUNKED_SCOPE_PREFIX)))
      )
        throw new Error("宿主尚未提供原数据的发布策略，待发送修改已保留");
      if (
        existing.source_id !== configuration.source ||
        existing.epoch !== configuration.epoch ||
        existing.profile_hash !== profile.hash ||
        existing.actor_id !== configuration.actor
      )
        throw new Error("复制身份或结构不匹配，必须先完成显式迁移或分支初始化");
      const seed = decodeReplicaCheckpoint(existing.checkpoint, profile);
      if (!sameBytes(existing.materialized, ROW_STORAGE_FORMAT))
        driver.db
          .transaction(() => {
            store.rowStorage.seed(seed.rows);
            store.rowStorage.replace(
              readLogicalRows(JSON.parse(existing.materialized.toString()), profile)
            );
            driver.db
              .prepare("UPDATE replica_state SET checkpoint=?,materialized=? WHERE id='main'")
              .run(Buffer.from(encodeReplicaCheckpoint({ ...seed, rows: [] })), ROW_STORAGE_FORMAT);
          })
          .immediate();
      return store;
    }
    if (checkpoint && "pages" in checkpoint) {
      await store.importCheckpoint(checkpoint);
      return store;
    }
    if (checkpoint) {
      const seed = decodeReplicaCheckpoint(encodeReplicaCheckpoint(checkpoint), profile);
      if (seed.source !== configuration.source || seed.epoch !== configuration.epoch)
        throw new Error("检查点不属于当前资料库");
      for (const table of profile.tables)
        if (
          (driver.db
            .prepare(`SELECT COUNT(*) FROM ${quoteIdentifier(table.name)}`)
            .pluck()
            .get() as bigint) !== 0n
        )
          throw new Error("加入复制资料库要求空目标，不能按名称合并独立资料库");
      const physical = new PhysicalRows(profile, seed.rows, [], driver.db, codecs);
      const desired = buildDesiredDatabase(driver, profile, seed.rows, physical);
      let delta: Buffer;
      try {
        delta = desired.diff(
          standaloneImage(driver.db.serialize()),
          profile.tables.map(table => table.name)
        );
      } finally {
        desired.close();
      }
      driver.db.transaction(() => {
        driver.apply(delta);
        persistBindings(driver.db, physical.bindings, profile);
        store.insertState(seed, seed.rows);
      })();
    } else {
      if (
        driver.db
          .prepare(
            "SELECT 1 FROM replica_inbox WHERE encoding_id GLOB 'bootstrap:*' AND status='received' LIMIT 1"
          )
          .get()
      )
        throw new Error("资料库初始化尚未完成，请继续接收原检查点");
      driver.db.transaction(() => {
        store.#chunkedBlobs.validate();
        const id = randomUUID();
        const seed = bootstrapRows(driver, profile, id, codecs);
        const checkpoint: ReplicaCheckpoint = {
          protocol: 1,
          source: configuration.source,
          epoch: configuration.epoch,
          profile: profile.hash,
          id,
          rows: seed.rows,
        };
        persistBindings(driver.db, seed.bindings, profile);
        store.insertState(checkpoint, seed.rows);
      })();
    }
    return store;
  }
  private async importCheckpoint(source: ReplicaCheckpointSource): Promise<void> {
    if (!Number.isSafeInteger(source.rowCount) || source.rowCount < 0 || source.header.rows.length)
      throw new Error("分页检查点的行数或头部无效");
    const header = decodeReplicaCheckpoint(encodeReplicaCheckpoint(source.header), this.profile);
    if (header.source !== this.configuration.source || header.epoch !== this.configuration.epoch)
      throw new Error("检查点不属于当前资料库");
    for (const table of this.profile.tables)
      if (this.driver.db.prepare(`SELECT 1 FROM ${quoteIdentifier(table.name)} LIMIT 1`).get())
        throw new Error("加入复制资料库要求空目标，不能覆盖现有资料");
    const key = `bootstrap:${header.id}`,
      payload = Buffer.from(canonicalJson({ header, rowCount: source.rowCount }));
    type Receipt = { encoding_id: string; payload: Buffer; detail: string | null };
    const readReceipt = () =>
      this.driver.db
        .prepare(
          "SELECT encoding_id,payload,detail FROM replica_inbox WHERE encoding_id GLOB 'bootstrap:*' AND status='received'"
        )
        .get() as Receipt | undefined;
    const progress = (detail: string | null) => {
      const value: unknown = JSON.parse(detail ?? "null");
      const received: unknown =
        value && typeof value === "object" ? Reflect.get(value, "received") : undefined;
      if (typeof received !== "number" || !Number.isSafeInteger(received) || received < 0)
        throw new Error("检查点接纳进度损坏");
      return received;
    };
    this.driver.db
      .transaction(() => {
        const pending = readReceipt();
        if (pending && (pending.encoding_id !== key || !pending.payload.equals(payload)))
          throw new Error("正在接收不同的检查点，保留已接纳数据");
        if (!pending && this.rowStorage.baselineCount())
          throw new Error("发现无接纳回执的基线行，保留数据");
        this.driver.db
          .prepare(
            "INSERT OR IGNORE INTO replica_inbox(encoding_id,payload,status,detail) VALUES(?,?,'received',?)"
          )
          .run(key, payload, canonicalJson({ kind: "bootstrap", received: 0 }));
      })
      .immediate();
    let seen = 0;
    for await (const input of source.pages) {
      if (!input.length || input.length > 1000) throw new Error("检查点分页行数无效");
      const rows = readLogicalRows(input, this.profile);
      seen += rows.length;
      if (seen > source.rowCount) throw new Error("检查点行数超出声明");
      this.driver.db
        .transaction(() => {
          const receipt = readReceipt();
          if (!receipt || receipt.encoding_id !== key) throw new Error("检查点接纳回执丢失");
          const received = progress(receipt.detail) + this.rowStorage.stage(rows);
          if (received > source.rowCount) throw new Error("检查点接纳行数超出声明");
          this.driver.db
            .prepare("UPDATE replica_inbox SET detail=? WHERE encoding_id=?")
            .run(canonicalJson({ kind: "bootstrap", received }), key);
        })
        .immediate();
    }
    const receipt = readReceipt();
    if (seen !== source.rowCount || !receipt || progress(receipt.detail) !== source.rowCount)
      throw new Error("检查点分页尚未完整，已接纳数据可继续使用");
    const lookup = {
      row: (ref: LogicalRow["ref"]) => this.rowStorage.current(ref),
      binding: (ref: LogicalRow["ref"]) => this.rowStorage.byReference(ref),
    };
    const allocated = new Set(
      this.profile.tables.filter(table => table.identity !== "natural").map(table => table.name)
    );
    const reservations = new Map<string, bigint>();
    this.driver.db
      .transaction(() => {
        this.driver.db.pragma("defer_foreign_keys=ON");
        for (const page of this.rowStorage.baselinePages()) {
          const physical = new PhysicalRows(
            this.profile,
            page.filter(row => allocated.has(row.ref.table)),
            [],
            this.driver.db,
            this.codecs,
            lookup,
            reservations
          );
          persistBindings(this.driver.db, physical.bindings, this.profile);
        }
        const statements = new Map<string, Database.Statement>();
        for (const page of this.rowStorage.baselinePages()) {
          const physical = new PhysicalRows(
            this.profile,
            page,
            [],
            this.driver.db,
            this.codecs,
            lookup,
            reservations
          );
          persistBindings(this.driver.db, physical.bindings, this.profile);
          const insertions = page
            .filter(row => !row.deleted)
            .map(row => ({
              table: replicationTable(this.profile, row.ref.table),
              values: physical.values(row),
            }));
          const expected: CapturedRow[] = insertions.map(({ table, values }) => ({
            table: table.name,
            operation: "insert",
            indirect: false,
            primaryKey: table.columns.map(column => column.primaryKey > 0),
            oldValues: table.columns.map(() => undefined),
            newValues: values,
          }));
          this.driver.runVerified(
            expected,
            this.profile.tables.map(table => table.name),
            () => {
              for (const { table, values } of insertions) {
                let statement = statements.get(table.name);
                if (!statement) {
                  statement = this.driver.db.prepare(
                    `INSERT INTO ${quoteIdentifier(table.name)}(${table.columns.map(column => quoteIdentifier(column.name)).join(",")}) VALUES(${table.columns.map(() => "?").join(",")})`
                  );
                  statements.set(table.name, statement);
                }
                statement.run(
                  ...values.map(value => (value instanceof Uint8Array ? Buffer.from(value) : value))
                );
              }
            }
          );
        }
        const autonomous = this.profile.tables.filter(
          table => table.identity !== "natural" && /\bAUTOINCREMENT\b/i.test(table.sql)
        );
        if (autonomous.length) {
          const update = this.driver.db.prepare(
            "UPDATE sqlite_sequence SET seq=? WHERE name=? AND seq<?"
          );
          const insert = this.driver.db.prepare(
            "INSERT INTO sqlite_sequence(name,seq) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name=?)"
          );
          for (const table of autonomous) {
            const high = reservations.get(table.allocator) ?? 0n;
            update.run(high, table.name, high);
            insert.run(table.name, high, table.name);
          }
        }
        const foreignKeys = this.driver.db.pragma("foreign_key_check") as Record<string, unknown>[];
        if (foreignKeys.length) throw new Error("检查点安装未通过外键核验");
        this.#chunkedBlobs.validate();
        this.insertState(header, header.rows);
        this.driver.db.prepare("DELETE FROM replica_inbox WHERE encoding_id=?").run(key);
      })
      .immediate();
  }
  private stateOrNull(): LocalState | undefined {
    return this.driver.db.prepare("SELECT * FROM replica_state WHERE id='main'").get() as
      | LocalState
      | undefined;
  }
  private state(): LocalState {
    const state = this.stateOrNull();
    if (!state) throw new Error("复制状态丢失");
    return state;
  }
  private insertState(checkpoint: ReplicaCheckpoint, rows: readonly LogicalRow[]): void {
    validateImplicitReferences(this.driver.db, this.profile);
    this.#admissions.prepare();
    this.rowStorage.seed(checkpoint.rows);
    if (rows !== checkpoint.rows) this.rowStorage.replace(rows);
    this.driver.db
      .prepare(
        "INSERT INTO replica_state(id,source_id,epoch,profile_hash,actor_id,next_sequence,lamport,revision,checkpoint,materialized) VALUES('main',?,?,?,?,0,0,0,?,?)"
      )
      .run(
        this.configuration.source,
        this.configuration.epoch,
        this.profile.hash,
        this.configuration.actor,
        Buffer.from(encodeReplicaCheckpoint({ ...checkpoint, rows: [] })),
        ROW_STORAGE_FORMAT
      );
  }
  checkpoint(): ReplicaCheckpoint {
    return {
      ...decodeReplicaCheckpoint(this.state().checkpoint, this.profile),
      rows: this.rowStorage.all("baseline"),
    };
  }
  checkpointSource(): ReplicaCheckpointSource {
    const header = decodeReplicaCheckpoint(this.state().checkpoint, this.profile),
      rows = this.rowStorage;
    return {
      header,
      rowCount: rows.baselineCount(),
      pages: (async function* () {
        yield* rows.baselinePages();
      })(),
    };
  }
  *logicalRowPages(): Generator<LogicalRow[]> {
    yield* this.rowStorage.currentPages();
  }
  logicalRows(): LogicalRow[] {
    return this.rowStorage.all("current");
  }
  onCommitted(listener: (change: ReplicaCommitted) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  private notify(origin: ReplicaCommitted["origin"], tables: readonly string[]): void {
    const change = {
      origin,
      tables: [...new Set(tables)].sort(),
      revision: String(this.state().revision),
    };
    for (const listener of this.#listeners)
      try {
        listener(change);
      } catch (error) {
        console.error("复制提交订阅失败", error instanceof Error ? error.message : String(error));
      }
  }
  private assertMaterialized(
    driver: ReplicaDriver,
    rows: readonly LogicalRow[],
    bindings: readonly IdentityBinding[],
    partial = false
  ): void {
    if (
      driver.db
        .prepare("SELECT active FROM replica_install_context WHERE id='main'")
        .pluck()
        .get() !== 0n
    )
      throw new Error("复制安装作用域尚未结束，原资料保留");
    validateReplicaHierarchies(driver.db, this.profile);
    validateReplicaSlotKeys(driver.db, this.profile);
    validateReplicaUniqueKeys(driver.db, this.profile);
    if (!partial) new ChunkedBlobVerifier(driver.db, this.profile).validate(undefined, true);
    const physical = new PhysicalRows(this.profile, rows, bindings, driver.db, this.codecs);
    for (const table of this.profile.tables) {
      const normalizedValues = (input: readonly ReturnType<typeof sqlValue>[]) => {
        const values = new Map(table.columns.map((column, index) => [column.name, input[index]]));
        for (const field of table.fields) {
          const normalize = field.codec ? this.codecs[field.codec]?.normalizeSql : undefined;
          const before = field.columns.map(column => {
            const value = values.get(column);
            if (!value) throw new Error("复制审计列缺失");
            return value;
          });
          const after = normalize ? normalize(before) : before;
          for (const [index, column] of field.columns.entries()) {
            const value = after[index];
            if (!value) throw new Error("复制审计类型列数无效");
            values.set(column, field.jsonReferences ? normalizeJsonSql(value) : value);
          }
        }
        return canonicalJson(table.columns.map(column => values.get(column.name)));
      };
      const actual = (
        partial
          ? physical.bindings
              .filter(binding => binding.ref.table === table.name)
              .flatMap(binding => {
                const row = driver.db
                  .prepare(
                    `SELECT * FROM ${quoteIdentifier(table.name)} WHERE ${table.primaryKey.map(column => `${quoteIdentifier(column)} IS ?`).join(" AND ")}`
                  )
                  .get(...binding.local.map(bindValue));
                return row ? [row] : [];
              })
          : driver.db.prepare(`SELECT * FROM ${quoteIdentifier(table.name)}`).all()
      ) as Record<string, null | bigint | number | string | Buffer>[];
      const current = actual
        .map(row =>
          normalizedValues(table.columns.map(column => sqlValue(row[column.name] ?? null)))
        )
        .sort();
      const expected = rows
        .filter(row => !row.deleted && row.ref.table === table.name)
        .map(row => normalizedValues(physical.values(row).map(sqlValue)))
        .sort();
      if (canonicalJson(current) !== canonicalJson(expected))
        throw new Error(`检测到未进入复制事务的写入，保留本机数据并暂停覆盖: ${table.name}`);
    }
  }
  write<T>(body: (database: Database.Database) => T): T {
    if (this.#depth) return this.driver.db.transaction(() => body(this.driver.db))();
    this.reconcile();
    let event: ReplicaEvent | undefined;
    let verifiedStamp: string | undefined;
    let writtenStamp: string | undefined;
    let committedChanges: Buffer | undefined;
    let confirmAdmission: (() => void) | undefined;
    let projected: readonly string[] = [];
    let windowEntry:
      | { event: ReplicaEvent; before: readonly LogicalRow[]; settled: boolean }
      | undefined;
    const schema = this.driver.db.pragma("schema_version", { simple: true });
    const result = this.driver.db
      .transaction(() => {
        if (this.#verifiedFactsStamp !== this.driver.stamp())
          throw new Error("写入开始前数据库发生未核验变化，保留数据并重试");
        if (this.driver.db.pragma("foreign_keys", { simple: true }) !== 1n)
          throw new Error("复制事务要求启用外键");
        const state = this.state();
        const checkpoint = decodeReplicaCheckpoint(state.checkpoint, this.profile);
        const canSettle = !this.driver.db
          .prepare(
            "SELECT 1 FROM replica_applications WHERE status IN ('waiting','conflict') LIMIT 1"
          )
          .get();
        const sequence = increment(state.next_sequence),
          clock = increment(state.lamport);
        this.#depth++;
        const previousMode = this.driver.mode;
        this.driver.mode = 0;
        this.driver.start(this.profile.tables.map(table => table.name));
        try {
          const value = body(this.driver.db);
          if (
            value &&
            typeof value === "object" &&
            typeof Reflect.get(value, "then") === "function"
          )
            throw new Error("复制写事务不能等待异步工作");
          if (this.driver.db.pragma("schema_version", { simple: true }) !== schema)
            throw new Error("复制事务不能执行结构迁移");
          validateImplicitReferences(this.driver.db, this.profile);
          const bytes = this.driver.take();
          const changes = this.driver.inspect(bytes);
          this.#chunkedBlobs.validate(changes, true);
          if (changes.length) {
            const captured = normalizeCapture(
              this.driver,
              this.profile,
              changes,
              [],
              [],
              {
                protocol: 1,
                source: state.source_id,
                epoch: state.epoch,
                profile: state.profile_hash,
                actor: state.actor_id,
                sequence: String(sequence),
                clock: String(clock),
                id: replicaEventId(state.actor_id, String(sequence)),
              },
              checkpoint.id,
              this.codecs,
              this.rowStorage
            );
            if (captured.event.mutations.length) {
              event = decodeReplicaEvent(
                encodeReplicaEvent(captured.event),
                this.profile,
                this.limits
              );
              const rows = appendLocalReplicaEvent(
                this.profile,
                captured.observedRows,
                event,
                this.codecs
              );
              windowEntry = { event, before: captured.observedRows, settled: canSettle };
              const payload = Buffer.from(encodeReplicaEvent(event));
              this.driver.db
                .prepare(
                  "INSERT INTO replica_events(id,actor,sequence,lamport,payload) VALUES(?,?,?,?,?)"
                )
                .run(event.id, event.actor, sequence, clock, payload);
              this.driver.db.prepare("INSERT INTO replica_outbox VALUES(?)").run(event.id);
              this.driver.db
                .prepare("INSERT INTO replica_applications VALUES(?,'applied',?)")
                .run(event.id, canonicalJson({ event: event.id, status: "applied" }));
              persistBindings(this.driver.db, captured.bindings, this.profile);
              this.rowStorage.save(rows);
              const observed = new Map(
                captured.observedRows.map(row => [referenceKey(row.ref), row])
              );
              this.#publicationQueue?.capture(
                event,
                ref => observed.get(referenceKey(ref)) ?? this.rowStorage.current(ref)
              );
              this.driver.db
                .prepare(
                  "UPDATE replica_state SET next_sequence=?,lamport=?,revision=?,materialized=? WHERE id='main'"
                )
                .run(sequence, clock, increment(state.revision), ROW_STORAGE_FORMAT);
            }
          }
          projected = this.#projections.apply(changes, bytes);
          confirmAdmission = this.#admissions.prepare(
            codecAdmissionChanges(this.profile, this.driver.inspect(this.driver.take()))
          );
          this.#publicationQueue?.flush();
          if (projected.length && !event)
            this.driver.db
              .prepare("UPDATE replica_state SET revision=? WHERE id='main'")
              .run(increment(state.revision));
          writtenStamp = this.driver.stamp();
          committedChanges = this.driver.take();
          if (canSettle) verifiedStamp = writtenStamp;
          return value;
        } finally {
          this.driver.stop();
          this.driver.mode = previousMode;
          this.#depth--;
        }
      })
      .immediate();
    this.#projections.complete();
    confirmAdmission?.();
    if (verifiedStamp) this.#reconciledStamp = verifiedStamp;
    if (writtenStamp) this.#verifiedFactsStamp = writtenStamp;
    if (committedChanges) this.updateFactMirror(committedChanges);
    if (windowEntry && this.#eventWindow) {
      try {
        if (!windowEntry.settled) this.#eventWindow.clear();
        else
          this.#eventWindow.append(
            windowEntry.event,
            new Map(windowEntry.before.map(row => [referenceKey(row.ref), row])),
            this.driver.db
          );
      } catch (error) {
        this.#eventWindow.clear();
        console.warn(
          "复制尾段缓存已失效，后续使用完整重算",
          error instanceof Error ? error.message : String(error)
        );
      }
    }
    if (event || projected.length)
      this.notify("local", [
        ...(event?.mutations.map(mutation => mutation.row.table) ?? []),
        ...projected,
      ]);
    this.reconcile();
    return result;
  }
  frames(): Uint8Array[] {
    const events = this.driver.db
      .prepare(
        "SELECT e.payload,p.manifest FROM replica_events e LEFT JOIN replica_publication_members m ON m.event_id=e.id LEFT JOIN replica_publications p ON p.id=m.publication_id WHERE NOT EXISTS(SELECT 1 FROM replica_publication_pending q WHERE q.event_id=e.id) ORDER BY e.actor,e.sequence"
      )
      .all() as { payload: Buffer; manifest: string | null }[];
    const variants = this.driver.db
      .prepare(
        "SELECT i.payload,p.manifest FROM replica_inbox i LEFT JOIN replica_publication_members m ON m.event_id=i.event_id LEFT JOIN replica_publications p ON p.id=m.publication_id WHERE i.status IN ('known','received') AND i.event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM replica_publication_pending q WHERE q.event_id=i.event_id) ORDER BY i.encoding_id"
      )
      .all() as { payload: Buffer; manifest: string | null }[];
    return [
      ...new Map(
        [...events, ...variants].map(row => {
          const bytes = row.manifest
            ? wrapReplicaPublicationFrame(row.payload, row.manifest)
            : new Uint8Array(row.payload);
          return [Buffer.from(bytes).toString("base64"), bytes] as const;
        })
      ).values(),
    ];
  }
  framesPage(after?: string): Promise<ReplicaFramePage> {
    return readReplicaFramePage(
      async sql => this.driver.db.prepare(sql).all() as Record<string, unknown>[],
      after
    );
  }
  knownEncodings(encodings: readonly string[]): readonly string[] {
    const unique = [...new Set(encodings)];
    if (unique.some(value => !/^[a-f0-9]{64}$/.test(value))) throw new Error("收件身份无效");
    const known: string[] = [];
    for (let offset = 0; offset < unique.length; offset += 256) {
      const page = unique.slice(offset, offset + 256);
      const rows = this.driver.db
        .prepare(
          `SELECT encoding_id FROM replica_inbox WHERE encoding_id IN(${page.map(() => "?").join(",")})`
        )
        .all(...page) as { encoding_id: string }[];
      known.push(...rows.map(row => row.encoding_id));
    }
    return known;
  }
  backlog(): ReplicaBacklog {
    return readReplicaBacklog(this.driver.db.prepare(replicaBacklogSql).get());
  }
  outcomes(): EventOutcome[] {
    return (
      this.driver.db.prepare("SELECT detail FROM replica_applications ORDER BY event_id").all() as {
        detail: string;
      }[]
    ).map(row => JSON.parse(row.detail) as EventOutcome);
  }
  registerPublication(input: ReplicaPublicationGroup): void {
    const group = readReplicaPublicationGroup(input, this.limits.maxDependencies);
    const manifest = canonicalJson(group);
    if (Buffer.byteLength(manifest) > this.limits.maxBytes)
      throw new Error("复制发布清单超过接纳预算");
    if (this.driver.db.inTransaction) throw new Error("复制发布清单不能在业务事务内登记");
    let verifiedStamp: string | undefined;
    this.driver.db
      .transaction(() => {
        const owned = this.#verifiedFactsStamp === this.driver.stamp();
        this.recordPublication(group);
        if (owned) verifiedStamp = this.driver.stamp();
      })
      .immediate();
    if (verifiedStamp) this.#verifiedFactsStamp = verifiedStamp;
    this.#eventWindow?.clear();
  }
  private recordPublication(group: ReplicaPublicationGroup): void {
    group = readReplicaPublicationGroup(group, this.limits.maxDependencies);
    const manifest = canonicalJson(group);
    if (Buffer.byteLength(manifest) > this.limits.maxBytes)
      throw new Error("复制发布清单超过接纳预算");
    const previous = this.driver.db
      .prepare("SELECT manifest FROM replica_publications WHERE id=?")
      .pluck()
      .get(group.id);
    if (previous !== undefined) {
      if (previous !== manifest) throw new PublicationConflict("复制发布组已封存，不能修改成员");
      return;
    }
    const owner = this.driver.db
      .prepare("SELECT publication_id FROM replica_publication_members WHERE event_id=?")
      .pluck();
    for (const member of group.events)
      if (owner.get(member) !== undefined)
        throw new PublicationConflict("复制事件已经归属其他发布组");
    this.driver.db
      .prepare("INSERT INTO replica_publications(id,manifest) VALUES(?,?)")
      .run(group.id, manifest);
    const insert = this.driver.db.prepare(
      "INSERT INTO replica_publication_members(event_id,publication_id) VALUES(?,?)"
    );
    for (const member of group.events) insert.run(member, group.id);
    const applied = this.driver.db.prepare(
      "SELECT 1 FROM replica_applications WHERE event_id=? AND status='applied'"
    );
    if (group.events.some(member => applied.get(member))) {
      this.#publicationReplayRequired = true;
      this.#eventWindow?.clear();
    }
    const state = this.state();
    this.driver.db
      .prepare("UPDATE replica_state SET revision=? WHERE id='main'")
      .run(increment(state.revision));
  }
  publications(): ReplicaPublicationGroup[] {
    return (
      this.driver.db
        .prepare(
          "SELECT manifest FROM replica_publications UNION SELECT manifest FROM replica_publication_disputes ORDER BY manifest"
        )
        .all() as {
        manifest: string;
      }[]
    ).map(row =>
      readReplicaPublicationGroup(JSON.parse(row.manifest), this.limits.maxDependencies)
    );
  }
  private publicationsFor(events: readonly ReplicaEvent[]): ReplicaPublicationGroup[] {
    return (
      this.driver.db
        .prepare(
          "SELECT DISTINCT p.manifest FROM replica_publication_members m JOIN replica_publications p ON p.id=m.publication_id JOIN json_each(?) j ON j.value=m.event_id ORDER BY p.manifest"
        )
        .all(JSON.stringify(events.map(event => event.id))) as { manifest: string }[]
    ).map(row =>
      readReplicaPublicationGroup(JSON.parse(row.manifest), this.limits.maxDependencies)
    );
  }
  flushPublications(limit = 16): PublicationFlushResult {
    if (this.driver.db.inTransaction) throw new Error("复制发布冲刷不能在业务事务内嵌套调用");
    if (!this.#publicationQueue) {
      if (this.driver.db.prepare("SELECT 1 FROM replica_publication_pending LIMIT 1").get())
        throw new Error("宿主尚未提供原数据的发布策略，待发送修改已保留");
      return { sealed: [], waiting: [], failed: [], hasMore: false, pending: false };
    }
    let verifiedStamp: string | undefined;
    const result = this.driver.db
      .transaction(() => {
        const owned = this.#verifiedFactsStamp === this.driver.stamp();
        const result = this.#publicationQueue?.flush(limit);
        if (owned) verifiedStamp = this.driver.stamp();
        if (!result) throw new Error("复制发布策略已失效");
        return result;
      })
      .immediate();
    if (verifiedStamp) this.#verifiedFactsStamp = verifiedStamp;
    return result;
  }
  async receive(bytes: Uint8Array): Promise<"known" | "incompatible" | "invalid"> {
    if (bytes.length > this.limits.maxBytes) throw new Error("复制输入超过接纳预算");
    const payload = Buffer.from(bytes),
      encoding = await digest(payload);
    let event: ReplicaEvent | undefined,
      group: ReplicaPublicationGroup | undefined,
      eventPayload = payload,
      status: "known" | "incompatible" | "invalid" = "known",
      detail: string | null = null;
    try {
      const publication = readReplicaPublicationFrame(payload, this.profile, this.limits);
      group = publication?.group;
      event = publication?.event ?? decodeReplicaEvent(payload, this.profile, this.limits);
      if (group) eventPayload = Buffer.from(encodeReplicaEvent(event));
      if (event.source !== this.configuration.source || event.epoch !== this.configuration.epoch)
        throw new Error("复制包属于其他资料库或分支");
    } catch (error) {
      status = error instanceof UnsupportedReplicaProtocol ? "incompatible" : "invalid";
      detail = error instanceof Error ? error.message : String(error);
    }
    let verifiedStamp: string | undefined;
    this.driver.db
      .transaction(() => {
        const owned = this.#verifiedFactsStamp === this.driver.stamp();
        this.driver.db
          .prepare(
            "INSERT OR IGNORE INTO replica_inbox(encoding_id,payload,event_id,status,detail) VALUES(?,?,?,?,?)"
          )
          .run(encoding, payload, event?.id ?? null, status, detail);
        if (status !== "known" || !event) {
          if (owned) verifiedStamp = this.driver.stamp();
          return;
        }
        if (group) {
          try {
            this.driver.db.transaction(() => this.recordPublication(group))();
          } catch (error) {
            if (!(error instanceof PublicationConflict)) throw error;
            // 规范片段仍可转发；规划时隔离全部相连声明，不能让到达顺序决定赢家。
            const added = this.driver.db
              .prepare("INSERT OR IGNORE INTO replica_publication_disputes(manifest) VALUES(?)")
              .run(canonicalJson(group));
            if (added.changes) {
              this.#publicationReplayRequired = true;
              const state = this.state();
              this.driver.db
                .prepare("UPDATE replica_state SET revision=? WHERE id='main'")
                .run(increment(state.revision));
              this.#eventWindow?.clear();
            }
          }
        }
        this.driver.db
          .prepare(
            "UPDATE replica_inbox SET event_id=?,status=CASE WHEN status='invalid' THEN 'known' ELSE status END,detail=NULL WHERE encoding_id=? AND (event_id IS NOT ? OR status='invalid' OR detail IS NOT NULL)"
          )
          .run(event.id, encoding, event.id);
        const previous = this.driver.db
          .prepare("SELECT payload,equivocated FROM replica_events WHERE id=?")
          .get(event.id) as { payload: Buffer; equivocated: bigint } | undefined;
        const state = this.state();
        let changed = false;
        if (previous) {
          if (!sameBytes(previous.payload, eventPayload) && !previous.equivocated) {
            this.driver.db
              .prepare("UPDATE replica_events SET equivocated=1 WHERE id=?")
              .run(event.id);
            changed = true;
          }
        } else {
          this.driver.db
            .prepare(
              "INSERT INTO replica_events(id,actor,sequence,lamport,payload) VALUES(?,?,?,?,?)"
            )
            .run(event.id, event.actor, BigInt(event.sequence), BigInt(event.clock), eventPayload);
          changed = true;
        }
        if (changed)
          this.driver.db
            .prepare("UPDATE replica_inbox SET status='received' WHERE encoding_id=?")
            .run(encoding);
        if (changed || BigInt(event.clock) > state.lamport)
          this.driver.db
            .prepare("UPDATE replica_state SET lamport=?,revision=? WHERE id='main'")
            .run(
              BigInt(event.clock) > state.lamport ? BigInt(event.clock) : state.lamport,
              increment(state.revision)
            );
        if (owned) verifiedStamp = this.driver.stamp();
      })
      .immediate();
    if (verifiedStamp) this.#verifiedFactsStamp = verifiedStamp;
    return status;
  }
  prepare(): PreparedReplicaPlan {
    try {
      return this.prepareOnce(true);
    } catch (error) {
      if (!(error instanceof EventWindowFallback)) throw error;
      this.#eventWindow?.clear();
      this.#replay.fallbacks++;
      return this.prepareOnce(false);
    }
  }
  private prepareOnce(allowWindow: boolean): PreparedReplicaPlan {
    if (this.driver.db.inTransaction) throw new Error("复制规划不能在业务事务内执行");
    const before = this.driver.stamp();
    const data = this.driver.db.transaction(() => {
      if (this.#verifiedFactsStamp !== before) {
        this.#publicationReplayRequired = true;
        this.#eventWindow?.clear();
        this.#factMirror?.close();
        this.#factMirror = undefined;
        this.assertMaterialized(
          this.driver,
          this.rowStorage.all("current"),
          readBindings(this.driver.db)
        );
      }
      this.#factMirror ??= createFactMirror(this.driver, this.profile);
      const state = this.state();
      const hasPublications = Boolean(
        this.driver.db.prepare("SELECT 1 FROM replica_publications LIMIT 1").get()
      );
      const pendingScope = this.driver.db.prepare(
        "SELECT 1 FROM replica_publication_links WHERE kind='scope' AND link_key=? LIMIT 1"
      );
      const stored = this.driver.db
        .prepare("SELECT payload FROM replica_events WHERE id=?")
        .pluck();
      const inputs = readReplicaInputs(
        this.driver.db,
        this.profile,
        this.limits,
        allowWindow && this.#eventWindow
          ? pending => {
              const selection = this.#eventWindow?.select(this.driver.db, pending);
              if (!selection || !hasPublications) return selection;
              const selected = new Set(selection.events.map(event => event.id));
              return this.publicationsFor(selection.events).every(group =>
                group.events.every(member => selected.has(member))
              )
                ? selection
                : undefined;
            }
          : undefined,
        hasPublications && this.#publicationReplayRequired,
        this.#verifiedFactsStamp === before
          ? id => {
              if (!this.#publicationPolicy) return true;
              const payload = stored.get(id) as Buffer | undefined;
              if (!payload) return false;
              const event = decodeReplicaEvent(payload, this.profile, this.limits);
              if (event.actor === this.configuration.actor) return true;
              return this.#publicationPolicy
                .scopes(event, ref => this.rowStorage.current(ref))
                .every(
                  scope =>
                    !pendingScope.get(scope) &&
                    this.#publicationPolicy?.receivable?.(scope) !== false
                );
            }
          : undefined
      );
      const publications =
        inputs.incremental || inputs.window
          ? this.publicationsFor(inputs.decoded)
          : this.publications();
      const relevant = this.rowStorage.relevant(
        inputs.decoded,
        inputs.window?.previousRows,
        this.#admissions.readTables
      );
      const current = new Map(relevant.current.map(row => [referenceKey(row.ref), row]));
      const deferredEvents = new Map<string, readonly string[]>();
      const applied = this.driver.db.prepare(
        "SELECT 1 FROM replica_applications WHERE event_id=? AND status='applied'"
      );
      if (this.#publicationPolicy)
        for (const event of inputs.decoded) {
          // 本机新意图只延后尚未接纳的输入，不能撤回其已经观察过的远端前提。
          if (event.actor === this.configuration.actor || applied.get(event.id)) continue;
          const scopes = this.#publicationPolicy.scopes(
            event,
            ref => current.get(referenceKey(ref)) ?? this.rowStorage.current(ref)
          );
          const held = scopes.filter(
            scope =>
              pendingScope.get(scope) || this.#publicationPolicy?.receivable?.(scope) === false
          );
          if (held.length)
            deferredEvents.set(
              event.id,
              [...new Set(held)].sort().map(scope => `local-preparation:${scope}`)
            );
        }
      if (deferredEvents.size && inputs.window)
        throw new EventWindowFallback("本机准备范围阻止尾段接纳");
      return { state, ...inputs, relevant, publications, hasPublications, deferredEvents };
    })();
    if (this.driver.stamp() !== before) {
      this.#factMirror?.close();
      this.#factMirror = undefined;
      throw new Error("复制快照读取期间发生变化，请重试");
    }
    const {
      state,
      decoded,
      relevant,
      quarantined,
      incremental,
      knownApplied,
      window,
      publications,
      deferredEvents,
    } = data;
    const nextWindow = deferredEvents.size
      ? this.#eventWindow?.empty()
      : this.#eventWindow &&
        (window
          ? this.#eventWindow.empty(window.beforeClock)
          : incremental
            ? this.#eventWindow.fork()
            : this.#eventWindow.empty());
    this.#replay = {
      ...this.#replay,
      mode: window ? "window" : incremental ? "append" : "full",
      events: decoded.length,
    };
    const current = relevant.current,
      bindings = relevant.bindings;
    const mirror = this.#factMirror;
    if (!mirror) throw new Error("复制事实缓存丢失");
    if (mirror.db.inTransaction) {
      mirror.close();
      this.#factMirror = undefined;
      throw new Error("复制事实缓存存在未结束事务");
    }
    const incompleteManifests = new Set(
      (
        this.driver.db
          .prepare(
            "SELECT DISTINCT link_key FROM replica_publication_links WHERE kind='scope' AND substr(link_key,1,?)=?"
          )
          .pluck()
          .all(CHUNKED_SCOPE_PREFIX.length, CHUNKED_SCOPE_PREFIX) as string[]
      ).map(scope => scope.slice(CHUNKED_SCOPE_PREFIX.length))
    );
    const planner = new ReplicaConstraintPlanner(
      mirror,
      this.profile,
      bindings,
      this.codecs,
      incompleteManifests,
      this.driver.db
    );
    let capturing = false,
      saved = false;
    try {
      mirror.db.pragma("foreign_keys=OFF");
      mirror.start(this.profile.tables.map(table => table.name));
      capturing = true;
      mirror.db.exec("SAVEPOINT tau_replica_plan");
      saved = true;
      const checkpoint = {
        ...decodeReplicaCheckpoint(state.checkpoint, this.profile),
        rows: window
          ? window.rewind(relevant.current)
          : incremental
            ? relevant.current
            : relevant.baseline,
      };
      const plan = reconcileReplicaEvents(
        this.profile,
        checkpoint,
        decoded,
        rows => planner.validate(rows),
        quarantined,
        planner.codecs,
        knownApplied,
        undefined,
        publications,
        deferredEvents,
        nextWindow && !deferredEvents.size && (window || incremental)
          ? (events, before) => nextWindow.appendUnit(events, before, this.driver.db)
          : undefined
      );
      if (plan.outcomes.some(outcome => outcome.status !== "applied")) {
        nextWindow?.clear();
        if (window) throw new EventWindowFallback("尾段存在冲突或依赖等待");
      }
      const result = planner.result(plan.rows);
      const changeset = result.driver.take();
      const token: PreparedReplicaPlan = Object.freeze({ prepared: true });
      const outcome = this.driver.db
        .prepare("SELECT detail FROM replica_applications WHERE event_id=?")
        .pluck();
      this.#prepared.set(token, {
        stamp: before,
        revision: state.revision,
        plan,
        bindings: result.bindings,
        changeset,
        rowsChanged: canonicalJson(current) !== canonicalJson(plan.rows),
        outcomesChanged: plan.outcomes.some(
          value => outcome.get(value.event) !== canonicalJson(value)
        ),
        scope: new Set([...current, ...plan.rows].map(row => referenceKey(row.ref))),
        window: nextWindow,
        windowed: Boolean(window),
      });
      return token;
    } catch (error) {
      if (window) throw new EventWindowFallback("尾段重建依据不能通过核验", { cause: error });
      throw error;
    } finally {
      try {
        if (capturing) mirror.stop();
        if (saved) mirror.db.exec("ROLLBACK TO tau_replica_plan; RELEASE tau_replica_plan");
        mirror.db.pragma("foreign_keys=ON");
      } catch (error) {
        if (mirror.db.open) mirror.close();
        this.#factMirror = undefined;
        console.error(
          "复制规划缓存清理失败，已丢弃缓存，原资料未改动",
          error instanceof Error ? error.message : String(error)
        );
      }
    }
  }
  commit(token: PreparedReplicaPlan): "applied" | "stale" | "unchanged" {
    const prepared = this.#prepared.get(token);
    this.#prepared.delete(token);
    if (!prepared) throw new Error("复制计划无效或已经使用");
    let changed = false;
    let projected: readonly string[] = [];
    let cascaded: readonly string[] = [];
    let confirmAdmission: (() => void) | undefined;
    let verifiedStamp: string | undefined;
    const result = this.driver.db
      .transaction(() => {
        const state = this.state();
        if (this.driver.stamp() !== prepared.stamp || state.revision !== prepared.revision)
          return "stale" as const;
        if (!prepared.rowsChanged && !prepared.outcomesChanged) {
          if (this.#projections.pending) {
            projected = this.#projections.apply(undefined);
            if (projected.length) {
              this.driver.db
                .prepare("UPDATE replica_state SET revision=? WHERE id='main'")
                .run(increment(state.revision));
              changed = true;
            }
          }
          verifiedStamp = this.driver.stamp();
          return projected.length ? ("applied" as const) : ("unchanged" as const);
        }
        const previous = this.driver.mode;
        this.driver.mode = 1;
        try {
          cascaded = this.#cascades.apply(prepared.changeset);
          this.driver.applyVerified(
            prepared.changeset,
            this.profile.tables.map(table => table.name)
          );
          this.assertMaterialized(this.driver, prepared.plan.rows, prepared.bindings, true);
          persistBindings(this.driver.db, prepared.bindings, this.profile);
          this.rowStorage.replace(prepared.plan.rows, prepared.scope);
          const apply = this.driver.db.prepare(
            "INSERT INTO replica_applications(event_id,status,detail) VALUES(?,?,?) ON CONFLICT(event_id) DO UPDATE SET status=excluded.status,detail=excluded.detail"
          );
          for (const outcome of prepared.plan.outcomes) {
            apply.run(outcome.event, outcome.status, canonicalJson(outcome));
            this.driver.db
              .prepare(
                "UPDATE replica_inbox SET status='known' WHERE event_id=? AND status='received'"
              )
              .run(outcome.event);
          }
          projected = this.#projections.apply(this.driver.inspect(prepared.changeset));
          confirmAdmission = this.#admissions.prepare(
            codecAdmissionChanges(this.profile, this.driver.inspect(prepared.changeset))
          );
          this.driver.db
            .prepare("UPDATE replica_state SET revision=? WHERE id='main'")
            .run(increment(state.revision));
          changed = true;
          verifiedStamp = this.driver.stamp();
          return "applied" as const;
        } finally {
          this.driver.mode = previous;
        }
      })
      .immediate();
    if (changed) {
      confirmAdmission?.();
      this.updateFactMirror(prepared.changeset);
      if (this.#projections.changeset) this.updateFactMirror(this.#projections.changeset);
    }
    if (result === "stale") this.#eventWindow?.clear();
    else {
      this.#projections.complete();
      this.#eventWindow = prepared.window;
      this.#publicationReplayRequired = false;
      if (prepared.windowed) this.#replay.windowCommits++;
    }
    if (verifiedStamp) {
      this.#reconciledStamp = verifiedStamp;
      this.#verifiedFactsStamp = verifiedStamp;
    }
    if (changed)
      this.notify("remote", [
        ...this.driver.inspect(prepared.changeset).map(row => row.table),
        ...projected,
        ...cascaded,
      ]);
    return result;
  }
  reconcile(): void {
    if (this.#reconciledStamp === this.driver.stamp()) return;
    for (let attempt = 0; attempt < 3; attempt++)
      if (this.commit(this.prepare()) !== "stale") {
        return;
      }
    throw new Error("复制数据持续变化，原输入已保留，请稍后重试");
  }
  refreshProjections(): void {
    this.reconcile();
    if (!this.projectionTables.length) return;
    let projected: readonly string[] = [];
    let stamp: string | undefined;
    this.driver.db
      .transaction(() => {
        if (this.#verifiedFactsStamp !== this.driver.stamp())
          throw new Error("派生刷新前事实水位变化，请重试");
        projected = this.#projections.apply(undefined);
        if (projected.length)
          this.driver.db
            .prepare("UPDATE replica_state SET revision=? WHERE id='main'")
            .run(increment(this.state().revision));
        stamp = this.driver.stamp();
      })
      .immediate();
    this.#projections.complete();
    if (this.#projections.changeset) this.updateFactMirror(this.#projections.changeset);
    if (stamp) {
      this.#verifiedFactsStamp = stamp;
      this.#reconciledStamp = stamp;
    }
    if (projected.length) this.notify("local", projected);
  }
  close(): void {
    this.#listeners.clear();
    this.#factMirror?.close();
    this.driver.close();
  }
  /** 隔离观察采用外部已确认增量后，旧派生依据不能继续充当核验结果。 */
  invalidatePlanning(): void {
    if (this.#depth || this.driver.db.inTransaction)
      throw new Error("复制规划缓存只能在空闲观察上失效");
    this.#reconciledStamp = undefined;
    this.#verifiedFactsStamp = undefined;
    this.#publicationReplayRequired = true;
    this.#eventWindow?.clear();
    this.#factMirror?.close();
    this.#factMirror = undefined;
    this.#admissions.invalidate();
    this.#projections.invalidate();
  }
  private updateFactMirror(bytes: Uint8Array): void {
    const mirror = this.#factMirror;
    if (!mirror) return;
    try {
      mirror.db.transaction(() => {
        if (bytes.length) mirror.apply(bytes);
        syncFactSequences(this.driver, mirror, this.profile);
      })();
    } catch (error) {
      mirror.close();
      this.#factMirror = undefined;
      console.error(
        "复制事实缓存失效，下轮从已提交数据重建",
        error instanceof Error ? error.message : String(error)
      );
    }
  }
}
