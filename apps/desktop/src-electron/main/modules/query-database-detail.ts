import type Database from "better-sqlite3";
import { readQueryDetailTarget, type QueryDetailTarget } from "@tau/shared/query-database";
import type { QueryDetail, QueryDetailDocument } from "@/commands/contracts/query-detail";
import { normalizeDiaryDay } from "@/utils/diary-day";

function unavailable(): never {
  throw Object.assign(new Error("详情来源不存在或身份已变化"), {
    code: "QUERY_DETAIL_UNAVAILABLE",
  });
}

function identity(actual: number, expected?: number) {
  if (expected !== undefined && actual !== expected) unavailable();
}

function document(
  db: Database.Database,
  contentId: number,
  owner?: QueryDetailDocument["owner"],
  expected?: number
): QueryDetailDocument {
  if (!Number.isSafeInteger(contentId) || contentId <= 0) unavailable();
  const row = db
    .prepare("SELECT create_time FROM contents WHERE id=? AND ref_count>0")
    .get(contentId) as { create_time: number } | undefined;
  if (!row) unavailable();
  identity(row.create_time, expected);
  return { contentId, createdAt: row.create_time, ...(owner ? { owner } : {}) };
}

export function readQueryDetail(db: Database.Database, input: QueryDetailTarget): QueryDetail {
  const target = readQueryDetailTarget(input);
  if (!target) throw new Error("详情目标为空");
  // 任务详情由渲染层的待办与正文任务数据承载，不经正文详情读取
  if (target.kind === "task") throw new Error("任务详情不读取正文");
  if (target.kind === "content") {
    const { contentId, createdAt } = target.ref;
    const owned = db
      .prepare(`SELECT 1 FROM cards WHERE content_id=@id
      UNION ALL SELECT 1 FROM articles WHERE content_id=@id AND is_delete=0
      UNION ALL SELECT 1 FROM project_item WHERE content_id=@id
      UNION ALL SELECT 1 FROM diary_segments WHERE content_id=@id
      UNION ALL SELECT 1 FROM diary_entries WHERE content_id=@id
      UNION ALL SELECT 1 FROM todo_item WHERE description_content_id=@id
      UNION ALL SELECT 1 FROM calendar_event WHERE detail_content_id=@id
      UNION ALL SELECT 1 FROM plugin_entities WHERE content_id=@id AND orphaned_time IS NULL
      UNION ALL SELECT 1 FROM data_tables t,json_each(t.rows) r
        WHERE t.ref_count>0 AND json_extract(r.value,'$.detailContentId')=@id LIMIT 1`)
      .get({ id: contentId });
    if (!owned) unavailable();
    return { documents: [document(db, contentId, undefined, createdAt)] };
  }
  const ref = target.ref;
  if (ref.kind === "table-row") {
    const table = db
      .prepare("SELECT create_time,rows FROM data_tables WHERE id=? AND ref_count>0")
      .get(ref.tableId) as { create_time: number; rows: string } | undefined;
    if (!table || db.prepare("SELECT 1 FROM data_table_queries WHERE table_id=?").get(ref.tableId))
      unavailable();
    identity(table.create_time, ref.createdAt);
    const rows = JSON.parse(table.rows) as { id: string; detailContentId?: number }[];
    const row = rows.find(item => String(item.id) === ref.rowId);
    if (!row) unavailable();
    const item = db
      .prepare("SELECT id,title FROM database_item WHERE data_table_id=?")
      .get(ref.tableId) as { id: number; title: string } | undefined;
    return {
      documents: row.detailContentId ? [document(db, row.detailContentId)] : [],
      ...(item ? { original: { kind: "database", id: item.id, title: item.title } as const } : {}),
    };
  }
  const id = Number(ref.id);
  if (ref.kind === "diary" || ref.kind === "diary-moment") {
    const entry =
      ref.kind === "diary"
        ? db.prepare("SELECT id,create_time,date,content_id FROM diary_entries WHERE id=?").get(id)
        : db
            .prepare(`SELECT d.id,d.create_time,d.date,d.content_id,s.create_time AS moment_created
          FROM diary_segments s JOIN diary_entries d ON d.id=s.diary_id WHERE s.id=?`)
            .get(id);
    const diary = entry as
      | {
          id: number;
          create_time: number;
          date: string;
          content_id: number | null;
          moment_created?: number;
        }
      | undefined;
    if (!diary) unavailable();
    const createdAt = ref.kind === "diary" ? diary.create_time : diary.moment_created;
    if (createdAt === undefined) unavailable();
    identity(createdAt, ref.createdAt);
    const all = db
      .prepare(
        "SELECT id,content_id,create_time FROM diary_segments WHERE diary_id=? ORDER BY create_time,id"
      )
      .all(diary.id) as { id: number; content_id: number; create_time: number }[];
    const position = ref.kind === "diary-moment" ? all.findIndex(item => item.id === id) : -1;
    const segments = ref.kind === "diary-moment" ? all.slice(position, position + 1) : all;
    const documents: QueryDetailDocument[] = segments.map(segment => ({
      ...document(db, segment.content_id, { kind: "diary-moment", id: segment.id }),
      writtenAt: segment.create_time,
    }));
    if (
      ref.kind === "diary" &&
      diary.content_id &&
      !documents.some(item => item.contentId === diary.content_id)
    )
      documents.unshift(document(db, diary.content_id));
    return {
      documents,
      original: {
        kind: "diary",
        id: diary.id,
        date: normalizeDiaryDay(diary.date, diary.create_time),
      },
      ...(position >= 0 && all.length > 1
        ? { segment: { index: position, total: all.length } }
        : {}),
    };
  }
  const statements = {
    card: "SELECT create_time,content_id,NULL AS title FROM cards WHERE id=?",
    article: "SELECT create_time,content_id,title FROM articles WHERE id=? AND is_delete=0",
    document: "SELECT create_time,content_id,title FROM project_item WHERE id=?",
  };
  const row = db.prepare(statements[ref.kind]).get(id) as
    | { create_time: number; content_id: number | null; title: string | null }
    | undefined;
  if (!row) unavailable();
  identity(row.create_time, ref.createdAt);
  return {
    documents: row.content_id
      ? [
          document(db, row.content_id, {
            kind: ref.kind === "document" ? "project-item" : ref.kind,
            id,
          }),
        ]
      : [],
    original: { kind: ref.kind, id, ...(row.title ? { title: row.title } : {}) },
  };
}
