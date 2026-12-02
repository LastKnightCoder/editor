import type Database from "better-sqlite3";
import {
  compareStamp,
  compareText,
  readLogicalRows,
  nativeValue,
  referenceKey,
  type LogicalRow,
  type ReplicationProfile,
} from "@tau/db-schema/replication";
import {
  fsrsElapsedDays,
  fsrsGradeOf,
  fsrsIntervalMs,
  fsrsSchedule,
  fsrsStatusAfter,
} from "@tau/shared/fsrs-schedule";
import { Buffer } from "../bytes";
import { readBindings } from "../physical";
import type { ReplicaProjector } from "../projections";

interface Seed {
  version: 1;
  dueTime: number;
  lastReviewTime: number | null;
  reviewCount: number;
  stability: number | null;
  difficulty: number | null;
  status: "new" | "learning" | "review";
}
const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);
function seedOf(raw: unknown): Seed {
  if (typeof raw !== "string") throw new Error("闪卡尚未准备共同排期起点，原进度保留");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("闪卡排期起点无效");
  const seed = value as Partial<Seed>;
  if (
    seed.version !== 1 ||
    !integer(seed.dueTime) ||
    (seed.lastReviewTime !== null && !integer(seed.lastReviewTime)) ||
    !integer(seed.reviewCount) ||
    seed.reviewCount < 0 ||
    !["new", "learning", "review"].includes(String(seed.status)) ||
    [seed.stability, seed.difficulty].some(
      value => value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    )
  )
    throw new Error("闪卡排期起点版本或数值无效，原进度保留");
  return seed as Seed;
}
type Review = {
  card_id: bigint;
  rating: string;
  review_time: bigint;
  schedule_version: bigint | null;
  row: LogicalRow;
};

/** 当前排期由完整保留的评分按逻辑版本重算，原评分结果仍作为来源快照保全。 */
export function flashcardReplicaProjection(
  db: Database.Database,
  profile: ReplicationProfile
): ReplicaProjector {
  for (const name of ["flashcards", "flashcard_reviews", "flashcard_references"])
    if (!profile.tables.some(table => table.name === name))
      throw new Error("闪卡排期投影缺少完整事实声明");
  return {
    tables: ["flashcards"],
    apply(changes) {
      if (
        changes?.every(
          change =>
            !["flashcards", "flashcard_reviews", "flashcard_references"].includes(change.table)
        )
      )
        return [];
      const bindings = new Map(
        readBindings(db).map(binding => [referenceKey(binding.ref), binding.local])
      );
      const reviews = new Map<bigint, Review[]>();
      const definition = profile.tables.find(table => table.name === "flashcard_reviews");
      if (!definition) throw new Error("闪卡评分声明缺失");
      const read = db
        .prepare(
          "SELECT card_id,rating,review_time,schedule_version FROM flashcard_reviews WHERE id=?"
        )
        .safeIntegers(true);
      const payloads = db
        .prepare(
          "SELECT COALESCE(materialized,baseline) payload FROM replica_rows WHERE table_name='flashcard_reviews'"
        )
        .all() as { payload: Buffer }[];
      for (const row of readLogicalRows(
        payloads.map(row => JSON.parse(row.payload.toString())),
        profile
      )) {
        if (row.deleted) continue;
        const key = bindings.get(referenceKey(row.ref));
        if (!key || key.length !== 1) throw new Error("闪卡评分缺少稳定本机地址");
        const value = read.get(nativeValue(key[0])) as Omit<Review, "row"> | undefined;
        if (!value) throw new Error("闪卡评分事实未物化");
        if (value.schedule_version === null) continue;
        if (value.schedule_version !== 1n) throw new Error("闪卡评分算法版本不兼容，原输入保留");
        const list = reviews.get(value.card_id) ?? [];
        list.push({ ...value, row });
        reviews.set(value.card_id, list);
      }
      const cards = db
        .prepare("SELECT id,schedule_seed,suspended FROM flashcards")
        .safeIntegers(true)
        .all() as { id: bigint; schedule_seed: string | null; suspended: bigint }[];
      const update = db.prepare(
        "UPDATE flashcards SET due_time=?,last_review_time=?,review_count=?,memory_stability=?,memory_difficulty=?,status=?,reference_summary=? WHERE id=? AND (due_time IS NOT ? OR last_review_time IS NOT ? OR review_count IS NOT ? OR memory_stability IS NOT ? OR memory_difficulty IS NOT ? OR status IS NOT ? OR reference_summary IS NOT ?)"
      );
      let changed = false;
      for (const card of cards) {
        const seed = seedOf(card.schedule_seed);
        let due = seed.dueTime,
          last = seed.lastReviewTime,
          count = seed.reviewCount,
          stability = seed.stability,
          difficulty = seed.difficulty,
          status = seed.status;
        const ordered = reviews.get(card.id) ?? [];
        ordered.sort(
          (left, right) =>
            compareStamp(left.row.lifecycle, right.row.lifecycle) ||
            (left.row.lifecycle.clock === "0" && left.review_time !== right.review_time
              ? left.review_time < right.review_time
                ? -1
                : 1
              : 0) ||
            compareText(referenceKey(left.row.ref), referenceKey(right.row.ref))
        );
        for (const review of ordered) {
          const time = Number(review.review_time);
          if (!integer(time)) throw new Error("闪卡评分时间超过范围");
          if (!["hard", "struggle", "normal", "easy"].includes(review.rating))
            throw new Error("闪卡评分无效");
          const next = fsrsSchedule(
            stability !== null && difficulty !== null ? { stability, difficulty } : null,
            fsrsElapsedDays(last, time),
            fsrsGradeOf(review.rating as "hard" | "struggle" | "normal" | "easy")
          );
          due = time + fsrsIntervalMs(next.intervalDays);
          last = time;
          count++;
          stability = next.stability;
          difficulty = next.difficulty;
          status = fsrsStatusAfter(next.intervalDays);
          if (
            !integer(due) ||
            !integer(count) ||
            !Number.isFinite(stability) ||
            !Number.isFinite(difficulty)
          )
            throw new Error("闪卡重算排期超过范围");
        }
        const titles = db
          .prepare(
            "SELECT title FROM flashcard_references WHERE card_id=? ORDER BY update_time DESC,title COLLATE BINARY,create_time LIMIT 3"
          )
          .pluck()
          .all(card.id) as string[];
        const state = [
          BigInt(due),
          last === null ? null : BigInt(last),
          BigInt(count),
          stability,
          difficulty,
          card.suspended === 1n ? "suspended" : status,
          titles.join(" · ") || null,
        ] as const;
        changed = Boolean(update.run(...state, card.id, ...state).changes) || changed;
      }
      return changed ? ["flashcards"] : [];
    },
  };
}
