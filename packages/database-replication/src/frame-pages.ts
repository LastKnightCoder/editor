import { Buffer } from "./bytes";
import { wrapReplicaPublicationFrame } from "@tau/db-schema/replication";

export interface ReplicaFramePage {
  readonly frames: readonly Uint8Array[];
  readonly cursor: string;
  readonly hasMore: boolean;
}

interface FrameCursor {
  events: string;
  inbox: string;
  publications: string;
  member: string;
  schema?: string;
}

function readCursor(input?: string): FrameCursor {
  const value: unknown = input ? JSON.parse(input) : { events: "0", inbox: "0" };
  if (!value || typeof value !== "object") throw new Error("复制发件游标无效");
  const cursor = value as FrameCursor;
  for (const id of [cursor.events, cursor.inbox, cursor.publications ?? "0"])
    if (
      typeof id !== "string" ||
      !/^(0|[1-9][0-9]{0,18})$/.test(id) ||
      BigInt(id) > 9223372036854775807n
    )
      throw new Error("复制发件游标超出范围");
  if (
    cursor.member !== undefined &&
    (typeof cursor.member !== "string" ||
      cursor.member.length > 4096 ||
      cursor.member.includes("\0"))
  )
    throw new Error("复制发布成员游标无效");
  if (
    cursor.schema !== undefined &&
    (typeof cursor.schema !== "string" || !/^[0-9]+$/.test(cursor.schema))
  )
    throw new Error("复制发件结构游标无效");
  return {
    events: cursor.events,
    inbox: cursor.inbox,
    publications: cursor.publications ?? "0",
    member: cursor.member ?? "",
    ...(cursor.schema ? { schema: cursor.schema } : {}),
  };
}

/** 元数据不做删除压缩时，SQLite rowid 是本机耐久插入顺序，不是跨端事件身份。 */
export async function readReplicaFramePage(
  query: (sql: string) => Promise<readonly Record<string, unknown>[]>,
  after?: string,
  attempt = 0
): Promise<ReplicaFramePage> {
  const schema = String((await query("PRAGMA schema_version"))[0]?.schema_version);
  if (!/^[0-9]+$/.test(schema)) throw new Error("复制发件结构水位缺失");
  let cursor = readCursor(after);
  if (cursor.schema !== schema)
    cursor = { events: "0", inbox: "0", publications: "0", member: "", schema };
  const frames: Uint8Array[] = [];
  let hasMore = false;
  for (const [stream, table, filter] of [
    ["events", "replica_events", ""],
    ["inbox", "replica_inbox", "AND t.status IN('known','received') AND t.event_id IS NOT NULL"],
  ] as const) {
    const rows = await query(
      `SELECT CAST(t.rowid AS TEXT) AS position,t.payload,p.manifest FROM ${table} t
       LEFT JOIN replica_publication_members m ON m.event_id=t.${stream === "events" ? "id" : "event_id"}
       LEFT JOIN replica_publications p ON p.id=m.publication_id
       WHERE t.rowid>${cursor[stream]} ${filter}
       AND NOT EXISTS(SELECT 1 FROM replica_publication_pending q WHERE q.event_id=t.${stream === "events" ? "id" : "event_id"})
       ORDER BY t.rowid LIMIT 129`
    );
    for (const row of rows.slice(0, 128)) {
      if (
        typeof row.position !== "string" ||
        !(row.payload instanceof Uint8Array || Buffer.isBuffer(row.payload))
      )
        throw new Error("复制分页载荷损坏");
      cursor[stream] = row.position;
      if (row.manifest !== null && row.manifest !== undefined && typeof row.manifest !== "string")
        throw new Error("复制发布清单损坏");
      frames.push(
        typeof row.manifest === "string"
          ? wrapReplicaPublicationFrame(row.payload, row.manifest)
          : row.payload
      );
    }
    hasMore ||= rows.length > 128;
  }
  const publications = await query(
    `SELECT CAST(p.rowid AS TEXT) AS position,e.payload,p.manifest,m.event_id AS member
     FROM replica_publications p JOIN replica_publication_members m ON m.publication_id=p.id
     JOIN replica_events e ON e.id=m.event_id
     WHERE p.rowid>${cursor.publications} OR (p.rowid=${cursor.publications} AND m.event_id>'${cursor.member.replaceAll("'", "''")}')
     ORDER BY p.rowid,m.event_id LIMIT 129`
  );
  for (const row of publications.slice(0, 128)) {
    if (
      typeof row.position !== "string" ||
      typeof row.member !== "string" ||
      typeof row.manifest !== "string" ||
      !(row.payload instanceof Uint8Array || Buffer.isBuffer(row.payload))
    )
      throw new Error("复制发布分页载荷损坏");
    frames.push(wrapReplicaPublicationFrame(row.payload, row.manifest));
    cursor.publications = row.position;
    cursor.member = row.member;
  }
  hasMore ||= publications.length > 128;
  if (String((await query("PRAGMA schema_version"))[0]?.schema_version) !== schema) {
    if (attempt >= 2) throw new Error("复制发件期间结构持续变化，请稍后补传");
    return readReplicaFramePage(query, undefined, attempt + 1);
  }
  return { frames, cursor: JSON.stringify(cursor), hasMore };
}
