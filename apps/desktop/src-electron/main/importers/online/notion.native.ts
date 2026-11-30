import Database from "better-sqlite3";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { BlockElement } from "@tau/editor/api";
import type { NativeImporter, NativeImportContext } from "../types";
import { OnlineHttp, object, array, string } from "./http";
import { OnlineAssets, paragraph, leaf, link, displayValue, sourceTime, type Inline } from "./body";
import {
  NotionStore,
  notionId,
  notionSourceId,
  notionText,
  type NotionRecord,
} from "./notion-store";
import { NotionBody } from "./notion-body";

export function notionPropertyText(property: Record<string, unknown>) {
  const type = String(property.type),
    value = property[type];
  if (type === "title" || type === "rich_text") return notionText(value);
  if (type === "relation")
    return array(value ?? [], 10000)
      .map(value => notionId(object(value).id))
      .join(", ");
  if (type === "date" && value) {
    const date = object(value);
    return [date.start, date.end].filter(value => typeof value === "string").join(" → ");
  }
  if (type === "formula" && value) {
    const formula = object(value);
    return displayValue(formula[String(formula.type)]);
  }
  if (type === "rollup" && value) {
    const rollup = object(value);
    return displayValue(rollup[String(rollup.type)]);
  }
  return displayValue(value);
}

export async function importNotion(context: NativeImportContext, suppliedHttp?: OnlineHttp) {
  const connection = context.online;
  if (!connection || connection.provider !== "notion") throw new Error("请先连接 Notion 来源");
  const http = suppliedHttp ?? new OnlineHttp("notion", connection.token, context.checkpoint);
  const path = join(context.outputDirectory, `${randomUUID()}.sqlite`),
    db = new Database(path);
  try {
    db.exec("PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=FILE");
    const store = new NotionStore(db, http, context),
      assets = new OnlineAssets(db, http, context);
    await store.discover(connection.source);
    const total = (
      db.prepare("SELECT count(*) AS n FROM objects WHERE state=2").get() as { n: number }
    ).n;
    let done = 0;
    let after = 0;
    for (;;) {
      const record = db
        .prepare("SELECT rowid,* FROM objects WHERE state=2 AND rowid>? ORDER BY rowid LIMIT 1")
        .get(after) as (NotionRecord & { rowid: number }) | undefined;
      if (!record) break;
      after = record.rowid;
      context.checkpoint();
      const source = object(JSON.parse(record.raw)),
        body = new NotionBody(record.id, store, assets, context.checkpoint),
        nodes: BlockElement[] = [],
        tags: string[] = [];
      if (record.kind === "pages") {
        for (const [name, value] of Object.entries(object(source.properties))) {
          const property = object(value),
            type = String(property.type),
            field = property[type];
          if (type === "title" || field == null) continue;
          const content: Inline[] = [{ ...leaf(`${name}: `), bold: true }];
          if (type === "files") {
            nodes.push(paragraph(content));
            for (const value of array(field, 1024))
              nodes.push(...(await body.file(object(value), "file")));
            continue;
          } else if (type === "relation") {
            for (const [index, value] of array(field, 10000).entries()) {
              if (index) content.push(leaf(", "));
              content.push(body.target(notionId(object(value).id)));
            }
          } else if (type === "rich_text") content.push(...body.rich(field));
          else if (["url", "email", "phone_number"].includes(type)) {
            const text = string(field, 16384);
            content.push(
              link(
                type === "email"
                  ? `mailto:${text}`
                  : type === "phone_number"
                    ? `tel:${text}`
                    : text,
                text
              )
            );
          } else content.push(leaf(notionPropertyText(property)));
          nodes.push(paragraph(content));
          if (type === "multi_select")
            tags.push(...array(field, 10000).map(value => string(object(value).name, 1024)));
          if (type === "formula" || type === "rollup")
            body.warn("notion-computed", "公式与汇总保留本次读取的结果，不建立实时计算或同步");
        }
        nodes.push(...(await body.blocks()));
      } else {
        const description = notionText(source.description);
        if (description) nodes.push(paragraph(description));
        body.warn(
          "notion-database-snapshot",
          "数据库按可读取数据源和记录迁入；视图、权限、自动化与实时计算不迁移"
        );
        let children = 0;
        for (const row of db
          .prepare(
            "SELECT id,title FROM objects WHERE parent=? AND state=2 ORDER BY rowid LIMIT 201"
          )
          .iterate(record.id) as Iterable<{ id: string; title: string }>) {
          if (++children > 200) {
            body.warn(
              "notion-container-links",
              "此容器的其余记录保留在项目文档树中，正文只列出前 200 个链接"
            );
            break;
          }
          nodes.push(paragraph([body.target(row.id, row.title)]));
        }
      }
      const sourceUrl =
        typeof source.url === "string"
          ? source.url
          : `https://app.notion.com/p/${record.id.replaceAll("-", "")}`;
      nodes.push(paragraph([link(sourceUrl, "Notion 来源")]));
      const parent =
        record.parent && store.target(record.parent) ? notionSourceId(record.parent) : undefined;
      await context.emit({
        kind: "document",
        sourceId: notionSourceId(record.id),
        parentSourceId: parent,
        title: record.title,
        folder: [],
        body: { nodes },
        resources: [...body.resources.values()],
        tags,
        diagnostics: body.diagnostics,
        metadata: {
          createdAt: sourceTime(source.created_time),
          updatedAt: sourceTime(source.last_edited_time),
          properties: { objectId: record.id, objectType: record.kind, sourceUrl },
        },
      });
      if (record.kind === "data_sources") {
        const fields = Object.keys(object(source.properties));
        if (fields.length > 2048) throw new Error("Notion 数据源列数超过预算");
        if (fields.length) {
          const id = `${notionSourceId(record.id)}:table`;
          await context.emit({ kind: "table", sourceId: id, title: record.title, headers: fields });
          for (const row of db
            .prepare(
              "SELECT raw FROM objects WHERE parent=? AND kind='pages' AND state=2 ORDER BY rowid"
            )
            .iterate(record.id) as Iterable<{ raw: string }>) {
            const properties = object(object(JSON.parse(row.raw)).properties);
            await context.emit({
              kind: "table-row",
              sourceId: id,
              cells: fields.map(name =>
                properties[name] ? notionPropertyText(object(properties[name])) : ""
              ),
            });
          }
        }
      }
      context.progress(++done, total);
    }
  } finally {
    db.close();
    await rm(path, { force: true });
  }
}

export default { id: "notion-api", run: importNotion } satisfies NativeImporter;
