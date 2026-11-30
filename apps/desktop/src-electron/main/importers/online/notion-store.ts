import type Database from "better-sqlite3";
import type { NativeImportContext } from "../types";
import { OnlineHttp, OnlineApiError, object, array, string } from "./http";
import { displayValue } from "./body";

export const notionId = (value: unknown): string => {
  const id = string(value, 64).replaceAll("-", "").toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Notion 对象身份无效");
  return id.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
};
export const notionSourceId = (id: string) => `notion:${id}`;
export const notionText = (value: unknown): string =>
  array(value ?? [], 10000)
    .map(value => {
      const text = object(value);
      if (typeof text.plain_text === "string") return string(text.plain_text);
      if (text.type === "text") return string(object(text.text).content);
      if (text.type === "equation") return string(object(text.equation).expression);
      if (text.type === "mention") return displayValue(text.mention);
      return "";
    })
    .join("");

export interface NotionRecord {
  id: string;
  kind: string;
  parent: string | null;
  title: string;
  raw: string;
  state: number;
  depth: number;
}
export interface NotionBlock {
  id: string;
  raw: string;
}

export class NotionStore {
  private count = 0;
  constructor(
    readonly db: Database.Database,
    private readonly http: OnlineHttp,
    private readonly context: NativeImportContext
  ) {
    db.exec(
      "CREATE TABLE objects(id TEXT PRIMARY KEY,kind TEXT NOT NULL,parent TEXT,title TEXT NOT NULL DEFAULT '',raw TEXT NOT NULL DEFAULT '{}',state INTEGER NOT NULL DEFAULT 0,depth INTEGER NOT NULL); CREATE INDEX pending_objects ON objects(state); CREATE TABLE blocks(page TEXT NOT NULL,id TEXT NOT NULL,parent TEXT NOT NULL,position INTEGER NOT NULL,raw TEXT NOT NULL,depth INTEGER NOT NULL,PRIMARY KEY(page,id)); CREATE INDEX block_parents ON blocks(page,parent,position); CREATE TABLE cursors(scope TEXT,cursor TEXT,PRIMARY KEY(scope,cursor))"
    );
  }
  enqueue(id: string, kind: string, parent: string | null, depth: number) {
    if (depth > 64) throw new Error("Notion 页面层级超过 64 层预算");
    const result = this.db
      .prepare("INSERT OR IGNORE INTO objects(id,kind,parent,depth) VALUES(?,?,?,?)")
      .run(notionId(id), kind, parent, depth);
    if (result.changes && ++this.count > 100000)
      throw new Error("Notion 来源超过十万个对象，请分批迁移");
  }
  private cursor(scope: string, value: unknown): string | undefined {
    if (value == null) return undefined;
    const cursor = string(value, 16384);
    if (
      !cursor ||
      this.db.prepare("INSERT OR IGNORE INTO cursors VALUES(?,?)").run(scope, cursor).changes !== 1
    )
      throw new Error("Notion 分页游标重复，已停止以避免遗漏或循环");
    return cursor;
  }
  private async retrieve(id: string, kind: string) {
    if (kind !== "unknown") return object(await this.http.json(`/v1/${kind}/${id}`));
    for (const type of ["pages", "databases", "data_sources"]) {
      try {
        return object(await this.http.json(`/v1/${type}/${id}`));
      } catch (error) {
        if (!(error instanceof OnlineApiError) || error.status !== 404) throw error;
      }
    }
    throw new OnlineApiError(404);
  }
  private async properties(id: string, properties: Record<string, unknown>) {
    for (const [name, value] of Object.entries(properties)) {
      const property = object(value),
        type = property.type;
      const initial = property[String(type)];
      if (
        !(
          property.has_more === true ||
          (["title", "rich_text", "relation", "people"].includes(String(type)) &&
            Array.isArray(initial) &&
            initial.length >= 25)
        )
      )
        continue;
      let cursor: string | undefined;
      const output: unknown[] = [];
      let bytes = 0;
      do {
        const params = new URLSearchParams({
          page_size: "100",
          ...(cursor ? { start_cursor: cursor } : {}),
        });
        let propertyId = string(property.id, 256);
        try {
          propertyId = decodeURIComponent(propertyId);
        } catch {
          throw new Error("Notion 属性身份编码无效");
        }
        const response = object(
          await this.http.json(
            `/v1/pages/${id}/properties/${encodeURIComponent(propertyId)}?${params}`
          )
        );
        if (response.object !== "list") break;
        for (const item of array(response.results, 100)) {
          const entry = object(item);
          output.push(entry[String(type)]);
          bytes += Buffer.byteLength(JSON.stringify(entry));
          if (output.length > 10000 || bytes > 1024 * 1024)
            throw new Error("Notion 单个属性超过预算");
        }
        cursor = response.has_more
          ? this.cursor(`property:${id}:${name}`, response.next_cursor)
          : undefined;
        if (response.has_more && !cursor) throw new Error("Notion 属性分页缺少游标");
      } while (cursor);
      if (output.length)
        properties[name] = { ...property, [String(type)]: output, has_more: false };
    }
  }
  private async blocks(page: NotionRecord) {
    const queue = [{ id: page.id, depth: 0 }];
    let count = 0,
      bytes = 0;
    while (queue.length) {
      const parent = queue.pop()!;
      if (parent.depth > 64) throw new Error("Notion 正文块层级超过 64 层预算");
      let cursor: string | undefined,
        position = 0;
      do {
        this.context.checkpoint();
        const params = new URLSearchParams({
          page_size: "100",
          ...(cursor ? { start_cursor: cursor } : {}),
        });
        const response = object(await this.http.json(`/v1/blocks/${parent.id}/children?${params}`));
        for (const value of array(response.results, 100)) {
          const block = object(value),
            id = notionId(block.id),
            raw = JSON.stringify(block);
          if (++count > 20000 || (bytes += Buffer.byteLength(raw)) > 16 * 1024 * 1024)
            throw new Error("Notion 单页正文块或字节超过预算，请拆分页后导入");
          this.db
            .prepare("INSERT INTO blocks VALUES(?,?,?,?,?,?)")
            .run(page.id, id, parent.id, position++, raw, parent.depth);
          if (block.type === "child_page") this.enqueue(id, "pages", page.id, page.depth + 1);
          else if (block.type === "child_database")
            this.enqueue(id, "databases", page.id, page.depth + 1);
          else if (block.has_children) queue.push({ id, depth: parent.depth + 1 });
        }
        cursor = response.has_more
          ? this.cursor(`blocks:${page.id}:${parent.id}`, response.next_cursor)
          : undefined;
        if (response.has_more && !cursor) throw new Error("Notion 正文分页缺少游标");
      } while (cursor);
    }
  }
  async discover(root: string) {
    this.enqueue(root, "unknown", null, 0);
    let done = 0;
    for (;;) {
      this.context.checkpoint();
      const record = this.db
        .prepare("SELECT * FROM objects WHERE state=0 ORDER BY rowid LIMIT 1")
        .get() as NotionRecord | undefined;
      if (!record) break;
      this.db.prepare("UPDATE objects SET state=1 WHERE id=?").run(record.id);
      try {
        const source = await this.retrieve(record.id, record.kind);
        if (notionId(source.id) !== record.id) throw new Error("Notion 来源返回了不同的对象身份");
        const kind =
          source.object === "page"
            ? "pages"
            : source.object === "database"
              ? "databases"
              : source.object === "data_source"
                ? "data_sources"
                : "";
        if (!kind) throw new Error("不支持的 Notion 来源对象");
        if (source.in_trash || source.archived) {
          this.db.prepare("UPDATE objects SET state=3 WHERE id=?").run(record.id);
          await this.context.emit({
            kind: "diagnostic",
            sourceId: notionSourceId(record.id),
            code: "notion-archived",
            skipped: true,
            severity: "warning",
            message: "已跳过 Notion 回收站或归档对象",
          });
          continue;
        }
        let title = "";
        if (kind === "pages") {
          const properties = object(source.properties);
          if (Object.keys(properties).length > 2048) throw new Error("Notion 属性列数超过预算");
          await this.properties(record.id, properties);
          for (const property of Object.values(properties)) {
            const value = object(property);
            if (value.type === "title") title = notionText(value.title);
          }
          await this.blocks(record);
        } else {
          title = notionText(source.title);
          if (kind === "databases") {
            for (const value of array(source.data_sources, 256))
              this.enqueue(notionId(object(value).id), "data_sources", record.id, record.depth + 1);
          } else {
            let cursor: string | undefined;
            do {
              const response = object(
                await this.http.json(`/v1/data_sources/${record.id}/query`, {
                  page_size: 100,
                  ...(cursor ? { start_cursor: cursor } : {}),
                })
              );
              for (const value of array(response.results, 100)) {
                const page = object(value);
                this.enqueue(notionId(page.id), "pages", record.id, record.depth + 1);
              }
              cursor = response.has_more
                ? this.cursor(`query:${record.id}`, response.next_cursor)
                : undefined;
              if (response.has_more && !cursor) throw new Error("Notion 数据源分页缺少游标");
            } while (cursor);
          }
        }
        const raw = JSON.stringify(source);
        if (Buffer.byteLength(raw) > 4 * 1024 * 1024)
          throw new Error("Notion 单个对象属性超过 4 MiB 预算");
        this.db
          .prepare("UPDATE objects SET kind=?,title=?,raw=?,state=2 WHERE id=?")
          .run(kind, title.slice(0, 1024) || record.id, raw, record.id);
      } catch (error) {
        this.context.checkpoint();
        if (
          !record.parent ||
          !(error instanceof OnlineApiError) ||
          ![403, 404].includes(error.status)
        )
          throw error;
        this.db.prepare("UPDATE objects SET state=3 WHERE id=?").run(record.id);
        await this.context.emit({
          kind: "diagnostic",
          sourceId: notionSourceId(record.id),
          code: "notion-access",
          skipped: true,
          severity: "warning",
          message: "部分子页面没有读取权限，已跳过；请向连接共享该页面后重试",
        });
      }
      this.context.progress(++done, 0);
    }
  }
  children(page: string, parent = page) {
    return this.db
      .prepare("SELECT id,raw FROM blocks WHERE page=? AND parent=? ORDER BY position")
      .all(page, parent) as NotionBlock[];
  }
  target(id: string) {
    return this.db.prepare("SELECT id,title FROM objects WHERE id=? AND state=2").get(id) as
      | { id: string; title: string }
      | undefined;
  }
}
