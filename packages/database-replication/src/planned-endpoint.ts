import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import {
  canonicalJson,
  decodeReplicaCheckpoint,
  encodeReplicaCheckpoint,
  nativeValue,
  readSqlValue,
  readLogicalRows,
  wrapReplicaPublicationFrame,
  REPLICA_METADATA,
} from "@tau/db-schema/replication";
import type {
  ReplicaCheckpoint,
  ReplicaCheckpointSource,
  ReplicaCodecs,
  ReplicationProfile,
  TablePolicy,
  ReplicaPublicationGroup,
} from "@tau/db-schema/replication";
import {
  ReplicaStore,
  type ReplicaCommitted,
  type ReplicaConfiguration,
  type ReplicaStoreOptions,
} from "./store";
import type { ReplicaDriver } from "./driver";
import { standaloneImage } from "./physical";
import { readReplicaFramePage, type ReplicaFramePage } from "./frame-pages";
import type { PublicationFlushResult } from "./publication-queue";
import { replicaCascadeTables } from "./cascade-install";
import { readReplicaBacklog, replicaBacklogSql, type ReplicaBacklog } from "./backlog";
import { allocatorSequences, applyAllocatorSequences } from "./allocator-sequences";
import type { CapturedSourceCommit } from "./captured-source";

export interface PlannedReplicaEffects {
  publish(): void;
  discard(): void;
}
export interface PlannedReplicaCommit {
  readonly expected: string;
  readonly token: string;
  readonly bytes: Uint8Array;
  readonly sequences: Readonly<Record<string, string>>;
}
export interface PlannedReplicaAccess {
  request(input: Readonly<Record<string, unknown>>): Promise<unknown>;
  createDriver(image: Uint8Array): ReplicaDriver;
  check(): void;
  prepare?(advance: (input: CapturedSourceCommit) => boolean): Promise<void>;
  committed?(input: PlannedReplicaCommit): Promise<void>;
  effects?(database: Database.Database): PlannedReplicaEffects;
  readonly allocators?: readonly string[];
}
interface NativePlanningCache {
  readonly driver: ReplicaDriver;
  readonly store: ReplicaStore;
  token: string;
}

/** 模拟 WebView 与原生存储的隔离：规划在副本进行，原生只持有短 CAS 写事务。 */
export class PlannedReplicaEndpoint {
  #queue: Promise<unknown> = Promise.resolve();
  #listeners = new Set<(change: ReplicaCommitted) => void>();
  profile!: ReplicationProfile;
  #checkpoint!: ReplicaCheckpoint;
  #cache: NativePlanningCache | undefined;
  #snapshots = 0;
  #deltaBytes = 0;
  #staleCommits = 0;
  #captures = 0;
  constructor(
    private readonly access: PlannedReplicaAccess,
    readonly configuration: ReplicaConfiguration,
    readonly policies: Readonly<Record<string, TablePolicy>>,
    readonly codecs: ReplicaCodecs = {},
    readonly storeOptions: ReplicaStoreOptions = {}
  ) {}
  async initialize(checkpoint?: ReplicaCheckpoint): Promise<void> {
    await this.mutate(async store => {
      this.profile = store.profile;
      this.#checkpoint = store.checkpointSource().header;
    }, checkpoint);
  }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(operation);
    this.#queue = next.catch(() => undefined);
    return next;
  }
  get diagnostics() {
    return {
      snapshots: this.#snapshots,
      deltaBytes: this.#deltaBytes,
      staleCommits: this.#staleCommits,
      captures: this.#captures,
    };
  }
  get replayDiagnostics() {
    return this.#cache?.store.replayDiagnostics;
  }
  registerPublication(group: ReplicaPublicationGroup): Promise<void> {
    const frozen = structuredClone(group);
    return this.mutate(store => store.registerPublication(frozen));
  }
  publications(): Promise<ReplicaPublicationGroup[]> {
    return this.mutate(store => store.publications());
  }
  flushPublications(limit = 16): Promise<PublicationFlushResult> {
    return this.mutate(store => store.flushPublications(limit));
  }
  refreshProjections(): Promise<void> {
    return this.mutate(store => store.refreshProjections());
  }
  private discardCache(): void {
    const cache = this.#cache;
    this.#cache = undefined;
    if (cache?.driver.db.open) cache.store.close();
  }
  private advanceCaptured = (input: CapturedSourceCommit): boolean => {
    const cache = this.#cache;
    if (!cache) return false;
    if (cache.token !== input.expected) {
      this.discardCache();
      return false;
    }
    try {
      const { driver, store } = cache;
      const tables = this.access.allocators ?? [
        ...store.profile.tables.map(table => table.name),
        ...store.projectionTables,
        ...store.cascadeTables,
      ];
      const metadata: readonly string[] = REPLICA_METADATA.filter(
        name => !name.startsWith("replica_capture_") && name !== "replica_install_context"
      );
      if (
        input.batches.reduce((sum, bytes) => sum + bytes.length, input.bytes.length) >
          64 * 1024 * 1024 ||
        input.batches.some(bytes =>
          driver.inspect(bytes).some(row => !tables.includes(row.table))
        ) ||
        driver.inspect(input.bytes).some(row => !metadata.includes(row.table))
      )
        throw new Error("已确认来源增量超出接收观察范围");
      driver.db.transaction(() => {
        driver.db.pragma("defer_foreign_keys=ON");
        for (const bytes of input.batches) driver.applyCaptured(bytes);
        driver.applyVerified(input.bytes, metadata);
        applyAllocatorSequences(driver, input.sequences, tables);
      })();
      store.invalidatePlanning();
      cache.token = input.token;
      this.#captures++;
      return true;
    } catch (error) {
      this.discardCache();
      console.warn(
        "已确认来源增量的接收观察失效，下轮重新核验主库",
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }
  };
  private mutate<T>(
    operation: (store: ReplicaStore) => T | Promise<T>,
    checkpoint?: ReplicaCheckpoint,
    crashBeforeCommit = false
  ): Promise<T> {
    return this.exclusive(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.access.prepare?.(this.advanceCaptured);
        this.access.check();
        const current = await this.access.request({ command: "stamp" });
        this.access.check();
        if (
          !current ||
          typeof current !== "object" ||
          typeof Reflect.get(current, "token") !== "string"
        )
          throw new Error("手机原生水位无效");
        if (this.#cache && this.#cache.token !== Reflect.get(current, "token")) this.discardCache();
        let driver: ReplicaDriver | undefined = this.#cache?.driver;
        let stopNotices: (() => void) | undefined;
        let effects: PlannedReplicaEffects | undefined;
        try {
          let originalSequences: Record<string, string>;
          if (!this.#cache) {
            const response = await this.access.request({ command: "snapshot" });
            if (!response || typeof response !== "object") throw new Error("手机快照无效");
            const token = Reflect.get(response, "token"),
              encoded = Reflect.get(response, "image");
            if (typeof token !== "string" || typeof encoded !== "string")
              throw new Error("手机快照字段无效");
            this.#snapshots++;
            driver = this.access.createDriver(standaloneImage(Buffer.from(encoded, "base64")));
            originalSequences = allocatorSequences(driver, this.access.allocators);
            const tables = (
              driver.db
                .prepare(
                  "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'"
                )
                .all() as { name: string }[]
            )
              .map(row => row.name)
              .filter(
                name =>
                  REPLICA_METADATA.some(table => table === name) ||
                  (this.policies[name]?.scope ?? "fact") === "fact" ||
                  this.policies[name]?.scope === "projection"
              );
            const facts = new Set(
              tables.filter(
                name =>
                  !REPLICA_METADATA.some(table => table === name) &&
                  (this.policies[name]?.scope ?? "fact") === "fact"
              )
            );
            driver.startDelta([...new Set([...tables, ...replicaCascadeTables(driver.db, facts)])]);
            const store = await ReplicaStore.open(
              driver,
              this.configuration,
              this.policies,
              checkpoint,
              undefined,
              this.codecs,
              this.storeOptions
            );
            this.#cache = { driver, store, token };
          } else {
            driver = this.#cache.driver;
            originalSequences = allocatorSequences(driver, this.access.allocators);
            driver.startDelta([
              ...this.#cache.store.profile.tables.map(table => table.name),
              ...this.#cache.store.projectionTables,
              ...this.#cache.store.cascadeTables,
              ...REPLICA_METADATA,
            ]);
          }
          const { store, token } = this.#cache;
          const notices: ReplicaCommitted[] = [];
          stopNotices = store.onCommitted(change => notices.push(change));
          effects = this.access.effects?.(driver.db);
          const result = await operation(store);
          this.access.check();
          const delta = driver.takeDelta();
          const sequences = allocatorSequences(driver, this.access.allocators);
          if (!delta.length && canonicalJson(sequences) === canonicalJson(originalSequences)) {
            effects?.publish();
            return result;
          }
          const committed = await this.access.request({
            command: "commit",
            expected: token,
            bytes: delta.toString("base64"),
            sequences,
            crashBeforeCommit,
          });
          this.access.check();
          if (!committed || typeof committed !== "object") throw new Error("手机提交回执无效");
          if (Reflect.get(committed, "applied") !== true) {
            this.#staleCommits++;
            this.discardCache();
            continue;
          }
          const committedToken = Reflect.get(committed, "token");
          if (typeof committedToken !== "string") throw new Error("手机提交缺少事务内核验水位");
          this.#cache.token = committedToken;
          this.#deltaBytes += delta.length;
          await this.access.committed?.({
            expected: token,
            token: committedToken,
            bytes: delta,
            sequences,
          });
          effects?.publish();
          for (const change of notices)
            for (const listener of this.#listeners)
              try {
                listener(change);
              } catch (error) {
                console.error(
                  "手机提交订阅失败",
                  error instanceof Error ? error.message : String(error)
                );
              }
          return result;
        } catch (error) {
          if (this.#cache) this.discardCache();
          else if (driver?.db.open) driver.close();
          throw error;
        } finally {
          effects?.discard();
          stopNotices?.();
          if (driver?.db.open) driver.stopDelta();
        }
      }
      throw new Error("手机原生状态持续变化，未覆盖较新的数据");
    });
  }
  close(): Promise<void> {
    return this.exclusive(async () => {
      this.#listeners.clear();
      this.discardCache();
    });
  }
  async checkpointSource(): Promise<ReplicaCheckpointSource> {
    const count = (
      await this.rows("SELECT count(*) AS total FROM replica_rows WHERE baseline IS NOT NULL")
    )[0]?.total;
    const rowCount = Number(count);
    if (!Number.isSafeInteger(rowCount) || rowCount < 0) throw new Error("手机基线行数无效");
    const queryRows = this.rows.bind(this),
      profile = this.profile;
    return {
      header: decodeReplicaCheckpoint(encodeReplicaCheckpoint(this.#checkpoint), this.profile),
      rowCount,
      pages: (async function* () {
        let after: string | undefined;
        for (;;) {
          const cursor =
            after === undefined
              ? ""
              : `AND row_key>CAST(X'${Buffer.from(after).toString("hex")}' AS TEXT)`;
          const values = await queryRows(
            `SELECT row_key,baseline FROM replica_rows WHERE baseline IS NOT NULL ${cursor} ORDER BY row_key LIMIT 500`
          );
          if (!values.length) return;
          const last = values.at(-1)?.row_key;
          if (typeof last !== "string") throw new Error("手机基线分页游标无效");
          after = last;
          yield readLogicalRows(
            values.map(value => {
              if (!(value.baseline instanceof Uint8Array)) throw new Error("手机基线分页损坏");
              return JSON.parse(Buffer.from(value.baseline).toString());
            }),
            profile
          );
        }
      })(),
    };
  }
  onCommitted(listener: (change: ReplicaCommitted) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  write<T>(body: (database: Database.Database) => T, crashBeforeCommit = false): Promise<T> {
    return this.mutate(store => store.write(body), undefined, crashBeforeCommit);
  }
  receive(bytes: Uint8Array): Promise<"known" | "incompatible" | "invalid"> {
    return this.mutate(store => store.receive(bytes));
  }
  reconcile(): Promise<void> {
    return this.mutate(store => store.reconcile());
  }
  async backlog(): Promise<ReplicaBacklog> {
    return readReplicaBacklog((await this.query(replicaBacklogSql))[0]);
  }
  private query(sql: string): Promise<Record<string, unknown>[]> {
    return this.exclusive(async () => {
      await this.access.prepare?.(this.advanceCaptured);
      this.access.check();
      const response = await this.access.request({ command: "query", sql });
      if (
        !response ||
        typeof response !== "object" ||
        !Array.isArray(Reflect.get(response, "rows"))
      )
        throw new Error("手机查询回执无效");
      return (Reflect.get(response, "rows") as Record<string, unknown>[]).map(row =>
        Object.fromEntries(
          Object.entries(row).map(([name, value]) => [name, nativeValue(readSqlValue(value))])
        )
      );
    });
  }
  async frames(): Promise<Uint8Array[]> {
    const events = await this.query(
      "SELECT e.payload,p.manifest FROM replica_events e LEFT JOIN replica_publication_members m ON m.event_id=e.id LEFT JOIN replica_publications p ON p.id=m.publication_id WHERE NOT EXISTS(SELECT 1 FROM replica_publication_pending q WHERE q.event_id=e.id) ORDER BY e.actor,e.sequence"
    );
    const variants = await this.query(
      "SELECT i.payload,p.manifest FROM replica_inbox i LEFT JOIN replica_publication_members m ON m.event_id=i.event_id LEFT JOIN replica_publications p ON p.id=m.publication_id WHERE i.status IN ('known','received') AND i.event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM replica_publication_pending q WHERE q.event_id=i.event_id) ORDER BY i.encoding_id"
    );
    const frames = [...events, ...variants].map(row => {
      const bytes = row.payload;
      if (!(bytes instanceof Uint8Array)) throw new Error("手机事件载荷损坏");
      if (row.manifest !== null && typeof row.manifest !== "string")
        throw new Error("手机发布清单损坏");
      return typeof row.manifest === "string"
        ? wrapReplicaPublicationFrame(bytes, row.manifest)
        : bytes;
    });
    return [
      ...new Map(frames.map(frame => [Buffer.from(frame).toString("base64"), frame])).values(),
    ];
  }
  framesPage(after?: string): Promise<ReplicaFramePage> {
    return readReplicaFramePage(this.query.bind(this), after);
  }
  async knownEncodings(encodings: readonly string[]): Promise<readonly string[]> {
    const unique = [...new Set(encodings)];
    if (unique.some(value => !/^[a-f0-9]{64}$/.test(value))) throw new Error("手机收件身份无效");
    const known: string[] = [];
    for (let offset = 0; offset < unique.length; offset += 256) {
      const page = unique.slice(offset, offset + 256);
      const rows = await this.query(
        `SELECT encoding_id FROM replica_inbox WHERE encoding_id IN(${page.map(hash => `'${hash}'`).join(",")})`
      );
      for (const row of rows) {
        if (typeof row.encoding_id !== "string") throw new Error("手机收件身份损坏");
        known.push(row.encoding_id);
      }
    }
    return known;
  }
  async rows(sql: string): Promise<Record<string, unknown>[]> {
    return this.query(sql);
  }
}
