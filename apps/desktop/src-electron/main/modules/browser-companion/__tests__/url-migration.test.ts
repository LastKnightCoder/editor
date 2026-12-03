import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import type { ExcerptInput } from "@/entity/excerpt/types";
import ExcerptTable from "../../tables/excerpt";
import WebPageTable from "../../tables/web-page";
import { migrateWebPageUrls } from "../url-migration";

const input = (externalId: string, extra: Partial<ExcerptInput> = {}): ExcerptInput => ({
  externalId,
  quote: `原文 ${externalId}`,
  note: "",
  location: "",
  url: null,
  anchor: null,
  color: "yellow",
  sourceTime: null,
  ...extra,
});

describe("migrateWebPageUrls", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
  });
  afterEach(() => db.close());

  it("合并含追踪参数的重复网页，保留自定义标题、摘录与谱系，且二次执行幂等", () => {
    const clean = "https://example.com/post";
    const trackedA = "https://example.com/post?utm_source=twitter&fbclid=abc";
    const trackedB = "https://example.com/post?utm_medium=email#sec-1";

    WebPageTable.touch(db, trackedA, "原标题 A");
    WebPageTable.rename(db, trackedA, "我的自定义标题");
    ExcerptTable.syncSource(db, "web", trackedA, "我的自定义标题", [
      input("e1", { url: `${trackedA}#tau-hl=e1`, sourceTime: 100 }),
    ]);

    WebPageTable.touch(db, trackedB, "原标题 B");
    ExcerptTable.syncSource(db, "web", trackedB, "原标题 B", [
      input("e2", { url: `${trackedB}#tau-hl=e2`, sourceTime: 200 }),
    ]);

    db.prepare(
      `INSERT INTO entity_lineage (src_kind, src_id, src_anchor, dst_kind, dst_id, relation, create_time)
       VALUES ('web-page', ?, NULL, 'card', '42', 'saved_from', 150),
              ('web-page', ?, NULL, 'card', '42', 'saved_from', 160)`
    ).run(trackedA, trackedB);

    expect(migrateWebPageUrls(db)).toBe(2);
    // 幂等：再次执行不再改写
    expect(migrateWebPageUrls(db)).toBe(0);

    const pages = WebPageTable.listPages(db, { offset: 0, limit: 20, sort: "recent" });
    expect(pages.total).toBe(1);
    expect(pages.items[0]?.url).toBe(clean);
    expect(pages.items[0]?.title).toBe("我的自定义标题");
    expect(pages.items[0]?.count).toBe(2);

    const excerpts = ExcerptTable.listWebPage(db, clean);
    expect(excerpts.map(item => item.externalId).sort()).toEqual(["e1", "e2"]);
    expect(excerpts.every(item => item.url?.startsWith(`${clean}#tau-hl=`))).toBe(true);

    const lineage = db
      .prepare("SELECT src_id, dst_id FROM entity_lineage WHERE src_kind = 'web-page'")
      .all() as Array<{ src_id: string; dst_id: string }>;
    expect(lineage).toEqual([{ src_id: clean, dst_id: "42" }]);
  });

  it("仅存过页面笔记卡片（无标注、未改名）的网页进入伴读库列表", () => {
    const url = "https://example.com/note-only";
    WebPageTable.touch(db, url, "纯笔记页");
    const now = Date.now();
    const contentId = Number(
      db
        .prepare(
          "INSERT INTO contents (content, count, create_time, update_time) VALUES ('[]', 0, ?, ?)"
        )
        .run(now, now).lastInsertRowid
    );
    const cardId = Number(
      db
        .prepare(
          "INSERT INTO cards (content_id, tags, is_top, create_time, update_time) VALUES (?, '[]', 0, ?, ?)"
        )
        .run(contentId, now, now).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO entity_lineage (src_kind, src_id, src_anchor, dst_kind, dst_id, relation, create_time)
       VALUES ('web-page', ?, NULL, 'card', ?, 'saved_from', ?)`
    ).run(url, String(cardId), now);

    const pages = WebPageTable.listPages(db, { offset: 0, limit: 20, sort: "recent" });
    expect(pages.total).toBe(1);
    expect(pages.items[0]?.url).toBe(url);

    // 卡片删除后不再列出
    db.prepare("DELETE FROM cards WHERE id = ?").run(cardId);
    expect(WebPageTable.listPages(db, { offset: 0, limit: 20, sort: "recent" }).total).toBe(0);
  });
});
