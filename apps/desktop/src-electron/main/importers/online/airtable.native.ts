import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { importDocumentUrl, type ImportDiagnostic, type ImportResource } from "@tau/content-import";
import type { BlockElement } from "@tau/editor/api";
import type { NativeImporter, NativeImportContext } from "../types";
import { OnlineHttp, object, string, array } from "./http";
import {
  OnlineAssets,
  paragraph,
  leaf,
  link,
  media,
  displayValue,
  sourceTime,
  type Inline,
} from "./body";

interface Field {
  id: string;
  name: string;
  type: string;
  options?: Record<string, unknown>;
}
interface Table {
  id: string;
  name: string;
  primaryFieldId: string;
  fields: Field[];
}
const identity = (value: unknown, prefix: string) => {
  const id = string(value, 128);
  if (!new RegExp(`^${prefix}[a-zA-Z0-9]+$`).test(id)) throw new Error("Airtable 身份字段无效");
  return id;
};
const sourceId = (base: string, table: string, record: string) =>
  `airtable:${base}/${table}/${record}`;

export async function importAirtable(context: NativeImportContext, suppliedHttp?: OnlineHttp) {
  const connection = context.online;
  if (!connection || connection.provider !== "airtable") throw new Error("请先连接 Airtable 来源");
  const http = suppliedHttp ?? new OnlineHttp("airtable", connection.token, context.checkpoint);
  const path = join(context.outputDirectory, `${randomUUID()}.sqlite`),
    db = new Database(path);
  try {
    db.exec(
      "PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=FILE; CREATE TABLE records(table_id TEXT NOT NULL,id TEXT NOT NULL,source_id TEXT NOT NULL,title TEXT NOT NULL,raw TEXT NOT NULL,PRIMARY KEY(table_id,id)); CREATE INDEX record_ids ON records(id)"
    );
    const schema = object(await http.json(`/v0/meta/bases/${connection.source}/tables`));
    const tables: Table[] = array(schema.tables, 256).map(value => {
      const table = object(value);
      const fields = array(table.fields, 2048).map(value => {
        const field = object(value);
        return {
          id: identity(field.id, "fld"),
          name: string(field.name, 1024),
          type: string(field.type, 128),
          ...(field.options ? { options: object(field.options) } : {}),
        };
      });
      if (!fields.length || new Set(fields.map(field => field.id)).size !== fields.length)
        throw new Error("Airtable 字段为空或身份重复");
      const primaryFieldId = identity(table.primaryFieldId, "fld");
      if (!fields.some(field => field.id === primaryFieldId))
        throw new Error("Airtable 主字段不存在");
      return {
        id: identity(table.id, "tbl"),
        name: string(table.name, 1024),
        primaryFieldId,
        fields,
      };
    });
    if (new Set(tables.map(table => table.id)).size !== tables.length)
      throw new Error("Airtable 表身份重复");
    const insert = db.prepare("INSERT INTO records VALUES(?,?,?,?,?)"),
      cursors = new Set<string>();
    let count = 0;
    for (const table of tables) {
      let cursor: string | undefined;
      cursors.clear();
      do {
        context.checkpoint();
        const params = new URLSearchParams({
          pageSize: "100",
          returnFieldsByFieldId: "true",
          ...(cursor ? { offset: cursor } : {}),
        });
        const page = object(await http.json(`/v0/${connection.source}/${table.id}?${params}`));
        const records = array(page.records, 100);
        db.transaction(() => {
          for (const value of records) {
            const record = object(value),
              id = identity(record.id, "rec"),
              fields = object(record.fields);
            const title = displayValue(fields[table.primaryFieldId]) || id;
            const raw = JSON.stringify(record);
            if (raw.length > 4 * 1024 * 1024) throw new Error("Airtable 单条记录超过 4 MiB 预算");
            if (++count > 100000) throw new Error("在线来源超过十万条记录，请按 Base 分批迁移");
            insert.run(
              table.id,
              id,
              sourceId(connection.source, table.id, id),
              title.slice(0, 1024),
              raw
            );
          }
        })();
        cursor = page.offset == null ? undefined : string(page.offset, 16384);
        if (cursor !== undefined && (!cursor || cursors.has(cursor)))
          throw new Error("Airtable 分页游标重复，已停止以避免遗漏或循环");
        if (cursor) cursors.add(cursor);
        context.progress(count, 0);
      } while (cursor);
    }
    const assets = new OnlineAssets(db, http, context),
      find = db.prepare("SELECT source_id,title FROM records WHERE id=? LIMIT 2");
    let done = 0;
    for (const table of tables) {
      const tableSource = `airtable:${connection.source}/${table.id}`;
      await context.emit({
        kind: "table",
        sourceId: tableSource,
        title: table.name,
        headers: table.fields.map(field => field.name),
      });
      let after = 0;
      for (;;) {
        // Do not hold a SQLite iterator across downloads or resource-cache writes.
        const row = db
          .prepare(
            "SELECT rowid,id,source_id,title,raw FROM records WHERE table_id=? AND rowid>? ORDER BY rowid LIMIT 1"
          )
          .get(table.id, after) as
          | { rowid: number; id: string; source_id: string; title: string; raw: string }
          | undefined;
        if (!row) break;
        after = row.rowid;
        context.checkpoint();
        const record = object(JSON.parse(row.raw)),
          fields = object(record.fields),
          nodes: BlockElement[] = [],
          resources: ImportResource[] = [],
          tags: string[] = [],
          diagnostics: ImportDiagnostic[] = [],
          cells: string[] = [];
        const warn = (code: string, message: string) => {
          if (!diagnostics.some(item => item.code === code))
            diagnostics.push({ sourceId: row.source_id, code, message, severity: "warning" });
        };
        for (const field of table.fields) {
          const value =
            field.type === "checkbox" && fields[field.id] === undefined ? false : fields[field.id];
          const label = paragraph([{ ...leaf(`${field.name}: `), bold: true }]);
          const text = displayValue(value);
          cells.push(text);
          if (value === undefined || value === null) continue;
          if (field.type === "multipleAttachments") {
            nodes.push(label);
            for (const entry of array(value, 1024)) {
              const attachment = object(entry),
                name = string(attachment.filename, 1024);
              try {
                const resource = await assets.load(string(attachment.url, 16384), name);
                resources.push(resource);
                nodes.push(
                  media(resource, typeof attachment.type === "string" ? attachment.type : "")
                );
              } catch (error) {
                context.checkpoint();
                warn(
                  "airtable-asset",
                  `部分附件未下载：${error instanceof Error ? error.message : "下载失败"}`
                );
                nodes.push(paragraph(`[附件未下载：${name}]`));
              }
            }
          } else if (field.type === "multipleRecordLinks") {
            const inlines: Inline[] = [...label.children];
            for (const [index, entry] of array(value, 10000).entries()) {
              const id = identity(entry, "rec"),
                target = find.all(id) as { source_id: string; title: string }[];
              if (index) inlines.push(leaf(", "));
              inlines.push(
                target.length === 1
                  ? link(importDocumentUrl(target[0].source_id), target[0].title)
                  : leaf(id)
              );
              if (target.length !== 1)
                warn("airtable-link", "部分关联记录不在可访问的来源中，已保留原始记录 ID");
            }
            nodes.push(paragraph(inlines));
          } else {
            nodes.push(
              paragraph([
                ...label.children,
                ...(field.type === "url" ? [link(text, text)] : [leaf(text)]),
              ])
            );
          }
          if (field.type === "multipleSelects")
            tags.push(...array(value, 10000).map(value => string(value, 1024)));
          if (["formula", "rollup", "multipleLookupValues", "count"].includes(field.type))
            warn("airtable-computed", "公式、查找与汇总保留本次读取的值，不建立实时计算或同步");
          if (field.options?.isRichText || field.type === "richText")
            warn("airtable-richtext", "富文本字段已按原始 Markdown 文字保留");
        }
        const sourceUrl = `https://airtable.com/${connection.source}/${table.id}/${row.id}`;
        nodes.push(paragraph([link(sourceUrl, "Airtable 来源记录")]));
        await context.emit({
          kind: "document",
          sourceId: row.source_id,
          title: row.title,
          folder: [table.name],
          body: { nodes },
          resources,
          tags,
          diagnostics,
          metadata: {
            createdAt: sourceTime(record.createdTime),
            properties: {
              baseId: connection.source,
              tableId: table.id,
              recordId: row.id,
              sourceUrl,
            },
          },
        });
        await context.emit({ kind: "table-row", sourceId: tableSource, cells });
        context.progress(++done, count);
      }
    }
  } finally {
    db.close();
    await rm(path, { force: true });
  }
}

export default { id: "airtable-api", run: importAirtable } satisfies NativeImporter;
