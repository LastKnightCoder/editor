import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import type { CapturedRow } from "../driver";
import wordCountSql from "@tau/db-schema/src/diary/word-count.sql?raw";

/** 日期是分组，片段才是独立记录；旧首段别名不增加第二份持有。 */
export function diaryContentProjection(db: Database.Database, profile: ReplicationProfile) {
  const entries = profile.tables.find(table => table.name === "diary_entries");
  if (entries?.columnScopes.word_count !== "projection") return;
  if (!profile.tables.some(table => table.name === "diary_segments"))
    throw new Error("日记分组与片段必须共同接入复制");
  const columns = new Map(profile.tables.map(table => [table.name, table.columns]));
  const address = (value: unknown) => {
    if (typeof value !== "bigint" && typeof value !== "number")
      throw new Error("日记本机地址不是整数");
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("日记本机地址超过范围");
    return id;
  };
  const values = (change: CapturedRow, column: string) => {
    const index = columns.get(change.table)?.findIndex(item => item.name === column) ?? -1;
    return index < 0
      ? []
      : [change.oldValues[index], change.newValues[index]]
          .filter(value => value !== null && value !== undefined)
          .map(address);
  };
  const legacy = db
    .prepare("SELECT content_id FROM diary_entries WHERE id=? AND content_id IS NOT NULL")
    .pluck();
  const aliases = db
    .prepare(
      "SELECT count(*) FROM diary_entries e WHERE e.content_id=? AND EXISTS(SELECT 1 FROM diary_segments s WHERE s.diary_id=e.id AND s.content_id=e.content_id)"
    )
    .safeIntegers(true)
    .pluck();
  const segment = db
    .prepare("SELECT diary_id,content_id FROM diary_segments WHERE id=?")
    .safeIntegers(true);
  const owners = db
    .prepare(
      "SELECT diary_id FROM diary_segments WHERE content_id=? UNION SELECT id FROM diary_entries WHERE content_id=?"
    )
    .safeIntegers(true)
    .pluck();
  const count = db.prepare(wordCountSql);
  return {
    tables: ["diary_entries"],
    aliases(id: number) {
      const result = Number(aliases.get(id));
      if (!Number.isSafeInteger(result) || result < 0) throw new Error("日记兼容持有计数无效");
      return result;
    },
    targets(changes: readonly CapturedRow[] | undefined) {
      if (
        db
          .prepare(
            "SELECT 1 FROM diary_entries e WHERE e.content_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM diary_segments s WHERE s.diary_id=e.id AND s.content_id=e.content_id) LIMIT 1"
          )
          .get()
      )
        throw new Error("旧日记正文尚未进入片段，原资料保留");
      const ids = new Set<number>(),
        contents = new Set<number>();
      if (changes === undefined) {
        for (const id of db
          .prepare("SELECT id FROM diary_entries")
          .safeIntegers(true)
          .pluck()
          .all())
          ids.add(address(id));
        return { ids, contents };
      }
      for (const change of changes) {
        if (change.table === "diary_entries") for (const id of values(change, "id")) ids.add(id);
        if (change.table === "diary_segments") {
          for (const id of values(change, "diary_id")) ids.add(id);
          for (const id of values(change, "content_id")) contents.add(id);
          for (const id of values(change, "id")) {
            const current = segment.get(id) as { diary_id: bigint; content_id: bigint } | undefined;
            if (current) {
              ids.add(address(current.diary_id));
              contents.add(address(current.content_id));
            }
          }
        }
        if (change.table === "contents" || change.table === "content_document_states")
          for (const id of values(change, change.table === "contents" ? "id" : "content_id"))
            for (const owner of owners.all(id, id)) ids.add(address(owner));
      }
      for (const id of ids) {
        const content = legacy.get(id);
        if (content !== undefined && content !== null) contents.add(address(content));
      }
      return { ids, contents };
    },
    apply(ids: ReadonlySet<number>) {
      let changed = false;
      for (const id of ids) changed = Boolean(count.run({ id }).changes) || changed;
      return changed;
    },
  };
}
