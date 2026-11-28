import type Database from "better-sqlite3";
import type { WalkReason, WalkRef } from "@/types/random-walk";

export interface StoredWalkEntry {
  ref: WalkRef;
  reason: WalkReason;
}

export function storedWalkEntry(value: unknown): StoredWalkEntry {
  if (!value || typeof value !== "object") throw new Error("漫步牌堆条目无效");
  const { ref, reason } = value as Partial<StoredWalkEntry>;
  if (
    !ref ||
    !["card", "article", "project-item", "diary-moment", "pdf-annotation"].includes(ref.kind) ||
    !Number.isSafeInteger(ref.id) ||
    ref.id <= 0 ||
    !reason ||
    !(
      reason.type === "random" ||
      (reason.type === "stale" && Number.isSafeInteger(reason.days) && reason.days >= 0) ||
      (reason.type === "on-this-day" && Number.isSafeInteger(reason.years) && reason.years >= 0)
    )
  )
    throw new Error("漫步牌堆引用或原因无效");
  const storedReason: WalkReason =
    reason.type === "stale"
      ? { type: "stale", days: reason.days }
      : reason.type === "on-this-day"
        ? { type: "on-this-day", years: reason.years }
        : { type: "random" };
  return { ref: { kind: ref.kind, id: ref.id }, reason: storedReason };
}

export function parseStoredWalkEntries(raw: string): StoredWalkEntry[] {
  const items: unknown = JSON.parse(raw);
  if (!Array.isArray(items)) throw new Error("漫步牌堆不是数组");
  return items.map(storedWalkEntry);
}

export function upgradeWalkDecks(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='walk_daily_decks'").get();
  if (!exists) return;
  const rows = db.prepare("SELECT date,items FROM walk_daily_decks").all() as {
    date: string;
    items: string;
  }[];
  const write = db.prepare("UPDATE walk_daily_decks SET items=? WHERE date=?");
  for (const row of rows) {
    const next = JSON.stringify(parseStoredWalkEntries(row.items));
    if (next !== row.items) write.run(next, row.date);
  }
}
