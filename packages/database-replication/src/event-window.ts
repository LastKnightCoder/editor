import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import { compareStamp, referenceKey } from "@tau/db-schema/replication";
import type { LogicalRow, ReplicaEvent } from "@tau/db-schema/replication";

export interface EventWindowLimits {
  readonly maxTransactions?: number;
  readonly maxBytes?: number;
}
interface Entry {
  readonly event: ReplicaEvent;
  readonly events: readonly ReplicaEvent[];
  readonly firstClock: bigint;
  readonly before: readonly (readonly [string, LogicalRow | null])[];
  readonly bytes: number;
}
export interface EventWindowSelection {
  readonly events: readonly ReplicaEvent[];
  readonly beforeClock: bigint;
  readonly previousRows: readonly LogicalRow[];
  rewind(rows: readonly LogicalRow[]): LogicalRow[];
}

function boundedSize(value: unknown, budget: number): number {
  if (budget < 0) return Infinity;
  if (value === null) return 4;
  if (typeof value === "string")
    return value.length > budget ? Infinity : Buffer.byteLength(JSON.stringify(value));
  if (typeof value === "number" || typeof value === "boolean") return String(value).length;
  if (Array.isArray(value)) {
    let size = 2;
    for (const item of value) {
      size += 1 + boundedSize(item, budget - size);
      if (size > budget) return Infinity;
    }
    return size;
  }
  if (value && typeof value === "object") {
    let size = 2;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      size += 2 + boundedSize(key, budget - size) + boundedSize(item, budget - size);
      if (size > budget) return Infinity;
    }
    return size;
  }
  return Infinity;
}

export class ReplicaEventWindow {
  readonly maxTransactions: number;
  readonly maxBytes: number;
  #entries: Entry[] = [];
  #bytes = 0;
  #beforeClock = 0n;
  #initialized = false;
  constructor(limits: EventWindowLimits = {}) {
    this.maxTransactions = limits.maxTransactions ?? 32;
    this.maxBytes = limits.maxBytes ?? 8 * 1024 * 1024;
    if (
      !Number.isSafeInteger(this.maxTransactions) ||
      this.maxTransactions < 1 ||
      !Number.isSafeInteger(this.maxBytes) ||
      this.maxBytes < 1
    )
      throw new Error("复制尾段缓存预算无效");
  }
  get retainedTransactions(): number {
    return this.#entries.reduce((count, entry) => count + entry.events.length, 0);
  }
  get estimatedBytes(): number {
    return this.#bytes;
  }
  clear(): void {
    this.#entries = [];
    this.#bytes = 0;
    this.#beforeClock = 0n;
    this.#initialized = false;
  }
  fork(): ReplicaEventWindow {
    const next = new ReplicaEventWindow(this);
    next.#entries = [...this.#entries];
    next.#bytes = this.#bytes;
    next.#beforeClock = this.#beforeClock;
    next.#initialized = this.#initialized;
    return next;
  }
  empty(beforeClock?: bigint): ReplicaEventWindow {
    const next = new ReplicaEventWindow(this);
    if (beforeClock !== undefined) {
      next.#beforeClock = beforeClock;
      next.#initialized = true;
    }
    return next;
  }
  append(
    event: ReplicaEvent,
    before: ReadonlyMap<string, LogicalRow>,
    database: Database.Database
  ): void {
    this.appendUnit([event], before, database);
  }
  appendUnit(
    events: readonly ReplicaEvent[],
    before: ReadonlyMap<string, LogicalRow>,
    database: Database.Database
  ): void {
    const ordered = [...events].sort(compareStamp),
      event = ordered.at(-1),
      first = ordered[0];
    if (!event || !first) throw new Error("复制尾段单元不能为空");
    const last = this.#entries.at(-1);
    if (last && compareStamp(last.event, event) >= 0) {
      this.clear();
      return;
    }
    if (!this.#initialized) {
      this.#beforeClock = BigInt(
        database
          .prepare(
            "SELECT COALESCE(MAX(e.lamport),0) FROM replica_events e JOIN replica_applications a ON a.event_id=e.id WHERE a.status='applied' AND e.lamport<?"
          )
          .pluck()
          .get(BigInt(first.clock)) as bigint | number
      );
      this.#initialized = true;
    }
    const changed = new Set(
      events.flatMap(event => event.mutations.map(mutation => referenceKey(mutation.row)))
    );
    const rows = [...changed].map(key => [key, before.get(key) ?? null] as const);
    const bytes = boundedSize({ events, before: rows }, this.maxBytes);
    if (
      bytes > this.maxBytes ||
      events.length > this.maxTransactions ||
      BigInt(first.clock) <= this.#beforeClock
    ) {
      this.#entries = [];
      this.#bytes = 0;
      this.#beforeClock = BigInt(event.clock);
      return;
    }
    this.#entries.push({
      event,
      events: ordered,
      firstClock: BigInt(first.clock),
      before: rows,
      bytes,
    });
    this.#bytes += bytes;
    while (
      this.retainedTransactions > this.maxTransactions ||
      this.#bytes > this.maxBytes ||
      this.#entries.some(entry => entry.firstClock <= this.#beforeClock)
    ) {
      const removed = this.#entries.shift();
      if (!removed) break;
      this.#bytes -= removed.bytes;
      this.#beforeClock = BigInt(removed.event.clock);
    }
  }
  select(
    database: Database.Database,
    pending: readonly ReplicaEvent[]
  ): EventWindowSelection | undefined {
    if (
      !pending.length ||
      !this.#entries.length ||
      pending.some(event => BigInt(event.clock) <= this.#beforeClock)
    )
      return;
    const retained = new Set(this.#entries.flatMap(entry => entry.events.map(event => event.id)));
    const tail = database
      .prepare(
        "SELECT e.id FROM replica_events e JOIN replica_applications a ON a.event_id=e.id WHERE a.status='applied' AND e.lamport>? ORDER BY e.lamport DESC,e.actor DESC,e.sequence DESC LIMIT ?"
      )
      .all(this.#beforeClock, retained.size + 1) as { id: string }[];
    if (tail.length !== retained.size || tail.some(value => !retained.has(value.id))) return;
    const previous = database
      .prepare(
        "SELECT COALESCE(MAX(e.sequence),0) FROM replica_events e JOIN replica_applications a ON a.event_id=e.id WHERE a.status='applied' AND e.actor=? AND e.lamport<=?"
      )
      .pluck();
    for (const event of pending)
      if (
        BigInt(event.sequence) <=
        BigInt(previous.get(event.actor, this.#beforeClock) as bigint | number)
      )
        return;
    const entries = [...this.#entries];
    return {
      events: [...entries.flatMap(entry => entry.events), ...pending],
      beforeClock: this.#beforeClock,
      previousRows: entries.flatMap(entry => entry.before.flatMap(([, row]) => (row ? [row] : []))),
      rewind(rows) {
        const state = new Map(rows.map(row => [referenceKey(row.ref), row]));
        for (const entry of [...entries].reverse())
          for (const [key, row] of entry.before) {
            if (row) state.set(key, row);
            else state.delete(key);
          }
        return [...state.values()];
      },
    };
  }
}
