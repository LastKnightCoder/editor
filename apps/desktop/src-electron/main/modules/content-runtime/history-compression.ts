import type Database from "better-sqlite3";
import policy from "@tau/db-schema/document-history-policy.json";
import nextSql from "@tau/db-schema/src/history-archive/cold-next.sql?raw";
import updateSql from "@tau/db-schema/src/history-archive/compress.sql?raw";
import { compressHistoryPayload } from "../history-payload";
import { warnThrottled } from "../../utils/throttled-log";
import { retainLibraryHistory } from "./history-retention";

export interface HistoryCompressionResult {
  scanned: number;
  compressed: number;
  conflicted: number;
  skipped: number;
  savedBytes: number;
  cursor?: HistoryCompressionCursor;
  deferred?: boolean;
}

export interface HistoryCompressionCursor {
  time: number;
  document_id: string;
  sequence: number;
}

interface Candidate {
  document_id: string;
  sequence: number;
  version_key: string;
  metadata: string;
  payload: Buffer;
  time: number;
  library_identity: string;
}

function nonblocking<T>(db: Database.Database, operation: () => T): T {
  const timeout = db.pragma("busy_timeout", { simple: true }) as number;
  db.pragma("busy_timeout=0");
  try {
    return operation();
  } finally {
    if (db.open) db.pragma(`busy_timeout=${timeout}`);
  }
}
function busy(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    /^(SQLITE_BUSY|SQLITE_LOCKED)/.test(error.code)
  );
}

export async function compressLibraryHistory(
  db: Database.Database,
  options: {
    now?: number;
    limit?: number;
    signal?: AbortSignal;
    after?: HistoryCompressionCursor;
  } = {}
): Promise<HistoryCompressionResult> {
  const result: HistoryCompressionResult = {
    scanned: 0,
    compressed: 0,
    conflicted: 0,
    skipped: 0,
    savedBytes: 0,
  };
  if (!db.open || options.signal?.aborted) return result;
  if (db.readonly) {
    result.deferred = true;
    return result;
  }
  if (db.inTransaction) {
    result.deferred = true;
    return result;
  }
  const source = () =>
    JSON.stringify(
      db.prepare("SELECT source_id,baseline_id FROM library_identity WHERE id=1").get() ?? null
    );
  let identity: string;
  try {
    identity = nonblocking(db, source);
  } catch (error) {
    if (busy(error)) {
      result.deferred = true;
      return result;
    }
    throw error;
  }
  const cutoff = (options.now ?? Date.now()) - policy.coldAfterDays * 86_400_000;
  let cursor = options.after;
  while (db.open && !options.signal?.aborted && result.scanned < (options.limit ?? 64)) {
    if (db.inTransaction) {
      result.deferred = true;
      break;
    }
    let candidate: Candidate | undefined;
    try {
      candidate = nonblocking(db, () => {
        if (source() !== identity) {
          result.deferred = true;
          return undefined;
        }
        return db.prepare(nextSql).get({
          cutoff,
          after_time: cursor?.time ?? null,
          after_document: cursor?.document_id ?? null,
          after_sequence: cursor?.sequence ?? null,
        }) as Candidate | undefined;
      });
    } catch (error) {
      if (busy(error)) {
        result.deferred = true;
        break;
      }
      throw error;
    }
    if (!candidate) break;
    cursor = {
      time: candidate.time,
      document_id: candidate.document_id,
      sequence: candidate.sequence,
    };
    result.cursor = cursor;
    result.scanned++;
    const payload = await compressHistoryPayload(candidate.payload);
    if (!db.open || options.signal?.aborted) break;
    if (db.inTransaction) {
      result.deferred = true;
      break;
    }
    if (!payload) {
      result.skipped++;
      continue;
    }
    let changed = false;
    try {
      changed = nonblocking(db, () => {
        if (source() !== identity) {
          result.deferred = true;
          return false;
        }
        return (
          db.prepare(updateSql).run({
            payload,
            document_id: candidate.document_id,
            sequence: candidate.sequence,
            version_key: candidate.version_key,
            metadata: candidate.metadata,
            before_payload: candidate.payload,
            library_identity: candidate.library_identity,
          }).changes > 0
        );
      });
    } catch (error) {
      if (busy(error)) {
        result.deferred = true;
        break;
      }
      throw error;
    }
    if (result.deferred) break;
    if (changed) {
      result.compressed++;
      result.savedBytes += candidate.payload.length - payload.length;
    } else result.conflicted++;
  }
  return result;
}

const pending = new Map<Database.Database, HistoryCompressionCursor | undefined>();
const rescan = new WeakSet<Database.Database>();
let active: Database.Database | undefined;
let scheduled = false;
function drain(): void {
  if (scheduled || !pending.size) return;
  scheduled = true;
  setImmediate(() => {
    const next = pending.entries().next().value;
    if (!next) {
      scheduled = false;
      return;
    }
    const [db, after] = next;
    pending.delete(db);
    try {
      const retention = retainLibraryHistory(db);
      if (retention.deferred || retention.processed) {
        if (retention.processed) pending.set(db, after);
        scheduled = false;
        drain();
        return;
      }
    } catch (error) {
      warnThrottled("history-retention", "[history] 历史条数清理未完成，事务已回滚", error);
      scheduled = false;
      drain();
      return;
    }
    active = db;
    void compressLibraryHistory(db, { after })
      .then(result => {
        if (!result.deferred && result.scanned === 64 && db.open) pending.set(db, result.cursor);
        else if (!result.deferred && rescan.has(db) && db.open) {
          rescan.delete(db);
          pending.set(db, undefined);
        }
      })
      .catch(error =>
        warnThrottled("history-compression", "[history] 历史压缩未完成，原载荷保留", error)
      )
      .finally(() => {
        if (!pending.has(db)) rescan.delete(db);
        active = undefined;
        scheduled = false;
        drain();
      });
  });
}
export function requestHistoryCompression(db: Database.Database): void {
  if (!db.open) return;
  if (active === db) {
    rescan.add(db);
    return;
  }
  if (!pending.has(db)) pending.set(db, undefined);
  drain();
}
