import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import { decodeReplicaEvent, valueReferences } from "@tau/db-schema/replication";
import type {
  ReplicaDecodeLimits,
  ReplicaEvent,
  EventOutcome,
  ReplicationProfile,
  RowReference,
} from "@tau/db-schema/replication";
import type { EventWindowSelection } from "./event-window";

interface StoredEvent {
  payload: Buffer;
  equivocated: bigint;
}

function waitingRemainsBlocked(
  db: Database.Database,
  pending: readonly ReplicaEvent[],
  retainWaiting: ((event: string) => boolean) | undefined
): boolean {
  if (
    !pending.length ||
    !retainWaiting ||
    db.prepare("SELECT 1 FROM replica_applications WHERE status='conflict' LIMIT 1").get() ||
    db.prepare("SELECT 1 FROM replica_publication_disputes LIMIT 1").get()
  )
    return false;
  const selected = new Set(pending.map(event => event.id));
  const waiting = db
    .prepare("SELECT detail FROM replica_applications WHERE status='waiting'")
    .all() as { detail: string }[];
  if (!waiting.length) return false;
  const applied = db.prepare(
    "SELECT 1 FROM replica_applications WHERE event_id=? AND status='applied'"
  );
  for (const row of waiting) {
    const outcome = JSON.parse(row.detail) as EventOutcome;
    if (!retainWaiting(outcome.event)) return false;
    const dependencies = outcome.dependencies;
    // 本机准备条件可能已在宿主改变，不能仅用网络事件证明它仍然阻塞。
    if (
      !dependencies?.length ||
      dependencies.some(
        id => !id.includes("#") || id.startsWith("local-preparation:") || selected.has(id)
      ) ||
      dependencies.every(id => applied.get(id))
    )
      return false;
  }
  const ids = JSON.stringify([...selected]);
  // 新清单把既有等待成员纳入同一组时，旧回执与单元边界都需要重新规划。
  return !db
    .prepare(
      "SELECT 1 FROM replica_publication_members m JOIN json_each(?) j ON j.value=m.event_id JOIN replica_publication_members sibling ON sibling.publication_id=m.publication_id JOIN replica_events e ON e.id=sibling.event_id WHERE sibling.event_id NOT IN(SELECT value FROM json_each(?)) LIMIT 1"
    )
    .get(ids, ids);
}

/** 追加必须证明旧结果不变；新输入触及等待依据、迟到或冲突时仍完整重算。 */
export function readReplicaInputs(
  db: Database.Database,
  profile: ReplicationProfile,
  limits: ReplicaDecodeLimits,
  selectWindow?: (pending: readonly ReplicaEvent[]) => EventWindowSelection | undefined,
  forceFull = false,
  retainWaiting?: (event: string) => boolean
) {
  const pending = db
    .prepare(
      "SELECT payload,equivocated FROM replica_events WHERE id IN(SELECT event_id FROM replica_inbox WHERE status='received' AND event_id IS NOT NULL)"
    )
    .all() as StoredEvent[];
  let decoded = pending.map(row => decodeReplicaEvent(row.payload, profile, limits));
  const count = db.prepare("SELECT count(*) FROM replica_events").pluck().get() as bigint;
  const evaluated = db.prepare("SELECT count(*) FROM replica_applications").pluck().get() as bigint;
  const complete = count === evaluated + BigInt(pending.length),
    uncontested = !db.prepare("SELECT 1 FROM replica_events WHERE equivocated=1 LIMIT 1").get();
  const settled =
    complete &&
    uncontested &&
    !db
      .prepare("SELECT 1 FROM replica_applications WHERE status IN('waiting','conflict') LIMIT 1")
      .get();
  let incremental = !forceFull && complete && uncontested;
  if (incremental && decoded.length) {
    const clock =
      (db
        .prepare(
          "SELECT lamport FROM replica_events AS e WHERE EXISTS(SELECT 1 FROM replica_applications AS a WHERE a.event_id=e.id) ORDER BY lamport DESC LIMIT 1"
        )
        .pluck()
        .get() as bigint | undefined) ?? 0n;
    const sequence = db
      .prepare(
        "SELECT sequence FROM replica_events AS e WHERE actor=? AND EXISTS(SELECT 1 FROM replica_applications AS a WHERE a.event_id=e.id) ORDER BY sequence DESC LIMIT 1"
      )
      .pluck();
    const high = new Map<string, bigint>();
    for (const event of decoded) {
      if (!high.has(event.actor))
        high.set(event.actor, (sequence.get(event.actor) as bigint | undefined) ?? 0n);
      if (BigInt(event.clock) <= clock || BigInt(event.sequence) <= (high.get(event.actor) ?? 0n))
        incremental = false;
    }
  }
  if (incremental && !settled) incremental = waitingRemainsBlocked(db, decoded, retainWaiting);
  const window = !incremental && settled && !forceFull ? selectWindow?.(decoded) : undefined;
  const events =
    incremental || window
      ? pending
      : (db.prepare("SELECT payload,equivocated FROM replica_events").all() as StoredEvent[]);
  if (window) decoded = [...window.events];
  else if (!incremental)
    decoded = events.map(row => decodeReplicaEvent(row.payload, profile, limits));
  const knownApplied = new Set<string>();
  if (incremental || window) {
    const selected = new Set(decoded.map(event => event.id));
    const dependencies = new Set<string>();
    const reference = (ref: RowReference) => {
      if (ref.birth !== "keyed") dependencies.add(ref.birth);
    };
    for (const event of decoded) {
      for (const dependency of event.dependencies) dependencies.add(dependency);
      for (const mutation of event.mutations) {
        reference(mutation.row);
        if (mutation.kind === "restore") {
          if (mutation.previous) reference(mutation.previous);
          if (mutation.deletedBy) dependencies.add(mutation.deletedBy);
        }
        if (mutation.kind !== "delete")
          for (const field of Object.values(mutation.fields))
            for (const item of valueReferences(field)) reference(item.target);
      }
    }
    const status = db.prepare(
      "SELECT a.status,e.lamport FROM replica_applications a JOIN replica_events e ON e.id=a.event_id WHERE e.id=?"
    );
    for (const dependency of dependencies) {
      if (selected.has(dependency)) continue;
      const row = status.get(dependency) as { status: string; lamport: bigint } | undefined;
      if (row?.status === "applied" && (!window || row.lamport <= window.beforeClock))
        knownApplied.add(dependency);
    }
  }
  const quarantined = events.flatMap((row, index) =>
    row.equivocated && decoded[index] ? [decoded[index].id] : []
  );
  return { decoded, quarantined, incremental, knownApplied, window };
}
