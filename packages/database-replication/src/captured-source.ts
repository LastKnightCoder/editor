import { Buffer } from "./bytes";
import { createHash } from "./crypto";
import {
  canonicalJson,
  compileReplicationProfile,
  replicaMetadataPolicies,
  REPLICA_METADATA,
  type ReplicaCodecs,
  type TablePolicy,
  type ReplicaCheckpoint,
} from "@tau/db-schema/replication";
import type { ReplicaDriver } from "./driver";
import { readReplicationCatalog } from "./catalog";
import { standaloneImage } from "./physical";
import { ReplicaStore, type ReplicaStoreOptions } from "./store";
import type { PlannedReplicaCommit } from "./planned-endpoint";
import { applyAllocatorSequences } from "./allocator-sequences";

export interface CapturedSourceConfiguration {
  readonly sourceId: string;
  readonly generation: string;
  readonly epoch: string;
  readonly actor: string;
  readonly profileHash: string;
  readonly tables: readonly string[];
}
export interface CapturedSourceReceipt {
  readonly id: string;
  readonly transactionId: string;
  readonly payloadHash: string;
}
interface Batch extends CapturedSourceReceipt {
  readonly length: number;
  readonly parts: number;
  readonly configuration: string;
  readonly bytes?: Buffer;
}
export type CapturedSourceTail =
  | { readonly status: "snapshot-required" }
  | {
      readonly status: "ready";
      readonly stamp: string;
      readonly sequences: Readonly<Record<string, string>>;
      readonly batches: readonly {
        readonly receipt: CapturedSourceReceipt;
        readonly bytes: Uint8Array;
      }[];
    };
export interface CapturedSourceAccess {
  observe(): Promise<{ stamp: string; pending: boolean }>;
  tail(input: { expected: string; after: string }): Promise<CapturedSourceTail>;
  snapshot(): Promise<{ stamp: string; image: Uint8Array }>;
  inverse(receipt: CapturedSourceReceipt): Promise<Uint8Array>;
  commit(input: {
    expected: string;
    bytes: Uint8Array;
    receipts: readonly CapturedSourceReceipt[];
  }): Promise<string | null>;
  check(): void;
}
export interface CapturedSourceOptions {
  readonly configuration: CapturedSourceConfiguration;
  readonly policies: Readonly<Record<string, TablePolicy>>;
  readonly codecs?: ReplicaCodecs;
  readonly storeOptions?: ReplicaStoreOptions;
  readonly createDriver: (image: Uint8Array) => ReplicaDriver;
  readonly maxBatches?: number;
  readonly maxBytes?: number;
}
export type CapturedSourceResult =
  | { readonly status: "idle" | "stale"; readonly converted: 0 }
  | {
      readonly status: "committed";
      readonly converted: number;
      readonly pending: boolean;
      readonly metadataBytes: number;
      readonly checkpoint: ReplicaCheckpoint;
      readonly frames: readonly Uint8Array[];
      readonly eventCount: number;
      readonly continuation?: CapturedSourceCommit;
    };
export interface CapturedSourceCommit extends PlannedReplicaCommit {
  readonly batches: readonly Uint8Array[];
}
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const metadata = REPLICA_METADATA.filter(
  table => !table.startsWith("replica_capture_") && table !== "replica_install_context"
);

function readBatches(driver: ReplicaDriver, configuration: CapturedSourceConfiguration): Batch[] {
  const rows = driver.db
    .prepare(
      "SELECT id,transaction_id,configuration,byte_length,part_count,payload_hash FROM replica_capture_batches ORDER BY id LIMIT 8193"
    )
    .safeIntegers(true)
    .all() as {
    id: bigint;
    transaction_id: string;
    configuration: string;
    byte_length: bigint;
    part_count: bigint;
    payload_hash: string;
  }[];
  if (rows.length > 8192) throw new Error("捕获队列超过本轮观察预算，原批次保留");
  return rows.map(row => {
    if (
      canonicalJson(JSON.parse(row.configuration)) !== canonicalJson(configuration) ||
      row.id <= 0n ||
      row.byte_length <= 0n ||
      row.byte_length > 64n * 1024n * 1024n ||
      row.part_count !== (row.byte_length + 524287n) / 524288n ||
      !row.transaction_id ||
      !/^[a-f0-9]{64}$/.test(row.payload_hash)
    )
      throw new Error("原生捕获批次的来源、身份或容量无效");
    return {
      id: String(row.id),
      transactionId: row.transaction_id,
      payloadHash: row.payload_hash,
      length: Number(row.byte_length),
      parts: Number(row.part_count),
      configuration: row.configuration,
    };
  });
}
function readBytes(driver: ReplicaDriver, batch: Batch): Buffer {
  if (batch.bytes) {
    if (batch.bytes.length !== batch.length || hash(batch.bytes) !== batch.payloadHash)
      throw new Error("新增捕获载荷损坏，原件保留");
    return batch.bytes;
  }
  const rows = driver.db
    .prepare("SELECT part,bytes,sha256 FROM replica_capture_parts WHERE batch_id=? ORDER BY part")
    .safeIntegers(true)
    .iterate(BigInt(batch.id)) as Iterable<{ part: bigint; bytes: Buffer; sha256: string }>;
  const result = Buffer.alloc(batch.length);
  let part = 0,
    offset = 0;
  for (const row of rows) {
    if (
      row.part !== BigInt(part) ||
      !Buffer.isBuffer(row.bytes) ||
      !row.bytes.length ||
      row.bytes.length > 524288 ||
      offset + row.bytes.length > result.length ||
      hash(row.bytes) !== row.sha256
    )
      throw new Error("原生捕获分片顺序、长度或摘要不一致");
    row.bytes.copy(result, offset);
    offset += row.bytes.length;
    part++;
  }
  if (offset !== result.length || part !== batch.parts || hash(result) !== batch.payloadHash)
    throw new Error("原生捕获批次不完整，原件保留");
  return result;
}

async function openObservation(
  access: CapturedSourceAccess,
  options: CapturedSourceOptions
): Promise<CapturedObservation | undefined> {
  access.check();
  const snapshot = await access.snapshot();
  access.check();
  if (snapshot.image.byteLength > 256 * 1024 * 1024)
    throw new Error("首次捕获规划映像超过预算，原批次保留");
  const driver = options.createDriver(standaloneImage(Buffer.from(snapshot.image)));
  let store: ReplicaStore | undefined;
  try {
    const configuration = options.configuration,
      batches = readBatches(driver, configuration);
    if (!batches.length) {
      driver.close();
      return;
    }
    const saved = driver.db
      .prepare("SELECT configuration FROM replica_capture_state WHERE id='main'")
      .pluck()
      .get();
    if (
      typeof saved !== "string" ||
      canonicalJson(JSON.parse(saved)) !== canonicalJson(configuration)
    )
      throw new Error("原生捕获配置已变化");
    const profile = await compileReplicationProfile(
      readReplicationCatalog(driver.db),
      { ...options.policies, ...replicaMetadataPolicies },
      async bytes => hash(bytes)
    );
    access.check();
    if (
      profile.hash !== configuration.profileHash ||
      profile.tables.some(table => !configuration.tables.includes(table.name))
    )
      throw new Error("原生捕获没有覆盖准确复制profile，原件保留");
    for (let index = batches.length - 1; index >= 0; index--) {
      const batch = batches[index];
      if (!batch) throw new Error("原生捕获批次缺失");
      // 锁外原生端口按原身份返回SQLite自身的逆向changeset。
      readBytes(driver, batch);
      const inverse = await access.inverse({
        id: batch.id,
        transactionId: batch.transactionId,
        payloadHash: batch.payloadHash,
      });
      access.check();
      const rows = driver.inspect(inverse);
      if (rows.some(row => !configuration.tables.includes(row.table)))
        throw new Error("逆向捕获超出已配置物理表");
      driver.db.transaction(() => {
        driver.db.pragma("defer_foreign_keys=ON");
        driver.applyCaptured(inverse);
      })();
    }
    driver.startDelta(metadata);
    store = await ReplicaStore.open(
      driver,
      { source: configuration.sourceId, epoch: configuration.epoch, actor: configuration.actor },
      options.policies,
      undefined,
      undefined,
      options.codecs,
      // 来源投影已经随原事务提交，重新派生会破坏下一批捕获的准确前值。
      { ...options.storeOptions, projector: undefined }
    );
    access.check();
    const last = batches.at(-1);
    if (!last) throw new Error("原生捕获批次缺失");
    return { driver, store, batches, after: last.id, stamp: snapshot.stamp, delta: true };
  } catch (error) {
    if (driver.db.open) {
      driver.stopDelta();
      if (store) store.close();
      else driver.close();
    }
    throw error;
  }
}

interface CapturedObservation {
  readonly driver: ReplicaDriver;
  readonly store: ReplicaStore;
  batches: Batch[];
  after: string;
  stamp: string;
  delta: boolean;
  continuation?: { expected: string; sequences: Readonly<Record<string, string>> };
  sequences?: Readonly<Record<string, string>>;
}

/** 当前业务可领先元数据；缓存只保留已证明的隔离观察，不是另一份权威库。 */
export class CapturedSourcePlanner {
  #observation: CapturedObservation | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #closing = false;
  #snapshots = 0;
  #reuses = 0;
  #tails = 0;
  #tailBatches = 0;
  #installs = 0;
  readonly #limit: number;
  readonly #budget: number;
  private readonly options: CapturedSourceOptions;
  constructor(
    private readonly access: CapturedSourceAccess,
    options: CapturedSourceOptions
  ) {
    this.options = {
      ...options,
      configuration: structuredClone(options.configuration),
      policies: structuredClone(options.policies),
    };
    this.#limit = options.maxBatches ?? 64;
    this.#budget = options.maxBytes ?? 16 * 1024 * 1024;
    if (
      !Number.isSafeInteger(this.#limit) ||
      this.#limit < 1 ||
      this.#limit > 256 ||
      !Number.isSafeInteger(this.#budget) ||
      this.#budget < 1 ||
      this.#budget > 64 * 1024 * 1024
    )
      throw new Error("捕获转换批次超过预算");
  }
  get diagnostics() {
    return {
      snapshots: this.#snapshots,
      reuses: this.#reuses,
      tails: this.#tails,
      tailBatches: this.#tailBatches,
      installs: this.#installs,
    };
  }
  private check() {
    if (this.#closing) throw new Error("捕获规划器已关闭");
    this.access.check();
  }
  private discard() {
    const observed = this.#observation;
    this.#observation = undefined;
    if (observed?.driver.db.open) {
      observed.driver.stopDelta();
      observed.store.close();
    }
  }
  async close(): Promise<void> {
    this.#closing = true;
    await this.#queue;
    this.discard();
  }
  convert(): Promise<CapturedSourceResult> {
    const task = this.#queue.then(() => this.run());
    this.#queue = task.catch(() => undefined);
    return task;
  }
  /** 只接纳准确前值上的原生成功回执；未知间隔仍必须重新观察耐久主库。 */
  advance(input: PlannedReplicaCommit): Promise<boolean> {
    const frozen = { ...input, bytes: Buffer.from(input.bytes), sequences: { ...input.sequences } };
    const task = this.#queue.then(() => {
      this.check();
      const observed = this.#observation;
      if (!observed) return false;
      if (observed.stamp !== frozen.expected || observed.batches.length || observed.delta) {
        this.discard();
        return false;
      }
      try {
        const { driver, store } = observed;
        const tables = [...this.options.configuration.tables, ...metadata];
        if (
          frozen.bytes.length > 64 * 1024 * 1024 ||
          driver.inspect(frozen.bytes).some(row => !tables.includes(row.table))
        )
          throw new Error("已确认安装超出来源观察范围");
        driver.db.transaction(() => {
          driver.db.pragma("defer_foreign_keys=ON");
          driver.applyVerified(frozen.bytes, tables);
          applyAllocatorSequences(driver, frozen.sequences, this.options.configuration.tables);
        })();
        store.invalidatePlanning();
        observed.stamp = frozen.token;
        this.#installs++;
        return true;
      } catch (error) {
        this.discard();
        console.warn(
          "已提交增量的来源观察失效，下轮重新核验主库",
          error instanceof Error ? error.message : String(error)
        );
        return false;
      }
    });
    this.#queue = task.catch(() => undefined);
    return task;
  }
  private async run(): Promise<CapturedSourceResult> {
    try {
      this.check();
      const current = await this.access.observe();
      this.check();
      if (typeof current.stamp !== "string" || typeof current.pending !== "boolean")
        throw new Error("原生捕获水位无效");
      if (this.#observation) {
        if (current.stamp !== this.#observation.stamp) {
          if (!current.pending || !(await this.extend())) this.discard();
        } else this.#reuses++;
      }
      if (!current.pending) return { status: "idle", converted: 0 };
      if (!this.#observation) {
        this.#snapshots++;
        this.#observation = await openObservation(
          {
            observe: () => this.access.observe(),
            tail: input => this.access.tail(input),
            snapshot: () => this.access.snapshot(),
            inverse: receipt => this.access.inverse(receipt),
            commit: input => this.access.commit(input),
            check: () => this.check(),
          },
          this.options
        );
      }
      this.check();
      const observed = this.#observation;
      if (!observed || !observed.batches.length) return { status: "idle", converted: 0 };
      const { driver, store, batches } = observed;
      if (!observed.delta) driver.startDelta(metadata);
      observed.delta = true;
      const receipts: CapturedSourceReceipt[] = [];
      const raw: Uint8Array[] = [];
      let total = 0;
      for (let index = 0; index < batches.length; index++) {
        const batch = batches[index];
        if (!batch) throw new Error("原生捕获批次缺失");
        if (
          receipts.length >= this.#limit ||
          (receipts.length > 0 && total + batch.length > this.#budget)
        )
          break;
        if (batch.length > this.#budget)
          throw new Error("单份原生捕获超过本轮转换预算，原批次保留");
        const bytes = readBytes(driver, batch);
        store.write(() => driver.applyCaptured(bytes));
        raw.push(bytes);
        receipts.push({
          id: batch.id,
          transactionId: batch.transactionId,
          payloadHash: batch.payloadHash,
        });
        total += bytes.length;
      }
      const proof = observed.continuation;
      if (receipts.length === batches.length && observed.sequences) {
        const sequences = observed.sequences;
        driver.db.transaction(() =>
          applyAllocatorSequences(driver, sequences, this.options.configuration.tables)
        )();
      }
      const bytes = driver.takeDelta();
      driver.stopDelta();
      observed.delta = false;
      this.check();
      if (bytes.length > 64 * 1024 * 1024)
        throw new Error("捕获转换元数据超过提交预算，原批次保留");
      const checkpoint = store.checkpoint(),
        frames = store.frames(),
        eventCount = Number(driver.db.prepare("SELECT count(*) FROM replica_events").pluck().get());
      const committed = await this.access.commit({ expected: observed.stamp, bytes, receipts });
      this.check();
      if (committed === null) {
        this.discard();
        return { status: "stale", converted: 0 };
      }
      observed.batches.splice(0, receipts.length);
      observed.stamp = committed;
      const pending = observed.batches.length > 0;
      if (!pending) observed.sequences = undefined;
      observed.continuation = undefined;
      const continuation =
        !pending && proof
          ? {
              expected: proof.expected,
              token: committed,
              bytes,
              batches: raw,
              sequences: proof.sequences,
            }
          : undefined;
      // 元数据增长也受映像预算约束，超过时下一轮重新核验原生边界。
      if (
        Number(driver.db.pragma("page_count", { simple: true })) *
          Number(driver.db.pragma("page_size", { simple: true })) >
        256 * 1024 * 1024
      )
        this.discard();
      return {
        status: "committed",
        converted: receipts.length,
        pending,
        metadataBytes: bytes.length,
        checkpoint,
        frames,
        eventCount,
        continuation,
      };
    } catch (error) {
      this.discard();
      throw error;
    }
  }
  private async extend(): Promise<boolean> {
    const observed = this.#observation;
    if (!observed) return false;
    const tail = await this.access.tail({ expected: observed.stamp, after: observed.after });
    this.check();
    if (tail.status === "snapshot-required") return false;
    if (
      tail.status !== "ready" ||
      typeof tail.stamp !== "string" ||
      !Array.isArray(tail.batches) ||
      !tail.sequences ||
      typeof tail.sequences !== "object" ||
      Array.isArray(tail.sequences) ||
      Object.values(tail.sequences).some(value => typeof value !== "string") ||
      !tail.batches.length ||
      tail.batches.length > 256
    )
      throw new Error("原生捕获尾段回执无效");
    const batches: Batch[] = [];
    let after = BigInt(observed.after),
      total = 0;
    for (const item of tail.batches) {
      const { receipt } = item;
      if (
        !/^[1-9]\d*$/.test(receipt.id) ||
        BigInt(receipt.id) <= after ||
        !receipt.transactionId ||
        !/^[a-f0-9]{64}$/.test(receipt.payloadHash) ||
        !(item.bytes instanceof Uint8Array) ||
        !item.bytes.length ||
        hash(item.bytes) !== receipt.payloadHash
      )
        throw new Error("原生捕获尾段身份、顺序或摘要错误");
      after = BigInt(receipt.id);
      total += item.bytes.length;
      if (total > 16 * 1024 * 1024) throw new Error("原生捕获尾段超过预算");
      if (
        observed.driver
          .inspect(item.bytes)
          .some(row => !this.options.configuration.tables.includes(row.table))
      )
        throw new Error("新增捕获超出已配置物理表");
      batches.push({
        ...receipt,
        length: item.bytes.length,
        parts: Math.ceil(item.bytes.length / 524288),
        configuration: JSON.stringify(this.options.configuration),
        bytes: Buffer.from(item.bytes),
      });
    }
    if (
      observed.batches.length + batches.length > 8192 ||
      observed.batches.reduce((sum, batch) => sum + (batch.bytes?.length ?? 0), total) >
        64 * 1024 * 1024
    )
      return false;
    observed.sequences = { ...tail.sequences };
    observed.continuation = !observed.batches.length
      ? { expected: observed.stamp, sequences: observed.sequences }
      : undefined;
    observed.batches.push(...batches);
    observed.after = String(after);
    observed.stamp = tail.stamp;
    this.#tails++;
    this.#tailBatches += batches.length;
    return true;
  }
}

export async function convertCapturedSource(
  access: CapturedSourceAccess,
  options: CapturedSourceOptions
): Promise<CapturedSourceResult> {
  const planner = new CapturedSourcePlanner(access, options);
  try {
    return await planner.convert();
  } finally {
    await planner.close();
  }
}
