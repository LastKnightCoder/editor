import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import mainSql from "@tau/db-schema/schema/main.sql?raw";
import { readQueryDetail } from "../query-database-detail";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(mainSql);
  db.exec(`INSERT INTO contents(id,create_time,update_time,content,ref_count) VALUES
    (10,100,100,'[]',3),(11,101,101,'[]',1),(12,102,102,'[]',1);
    INSERT INTO cards(id,create_time,update_time,content_id) VALUES(1,20,20,10);
    INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(2,'文章',21,21,10);
    INSERT INTO project_item(id,create_time,update_time,title,content_id) VALUES(3,22,22,'文档',10);
    INSERT INTO diary_entries(id,type,date,create_time,update_time,content_id) VALUES(4,'daily','2026-11-29',23,23,11);
    INSERT INTO diary_segments(id,diary_id,content_id,create_time,update_time) VALUES(5,4,11,24,24),(6,4,12,25,25);`);
});
afterEach(() => db.close());

it("共用同一正文的不同实体保留各自来源上下文，解析不修改持有关系", () => {
  const before = db.prepare("SELECT * FROM contents ORDER BY id").all();
  for (const [kind, id, ownerKind] of [
    ["card", "1", "card"],
    ["article", "2", "article"],
    ["document", "3", "project-item"],
  ] as const) {
    expect(readQueryDetail(db, { kind: "entity", ref: { kind, id } }).documents).toEqual([
      { contentId: 10, createdAt: 100, owner: { kind: ownerKind, id: Number(id) } },
    ]);
  }
  expect(db.prepare("SELECT * FROM contents ORDER BY id").all()).toEqual(before);
});

it("日记展示全部分段，旧入口持有同一正文时只显示一次", () => {
  const detail = readQueryDetail(db, {
    kind: "entity",
    ref: { kind: "diary", id: "4", createdAt: 23 },
  });
  expect(detail.documents.map(item => [item.contentId, item.owner?.id])).toEqual([
    [11, 5],
    [12, 6],
  ]);
  expect(detail.original).toEqual({ kind: "diary", id: 4, date: "2026-11-29" });
  const moment = readQueryDetail(db, {
    kind: "entity",
    ref: { kind: "diary-moment", id: "6", createdAt: 25 },
  });
  expect(moment.documents.map(item => item.contentId)).toEqual([12]);
});

it("旧日记只有整篇正文时仍能打开，不因查看迁移或复制正文", () => {
  db.exec("DELETE FROM diary_segments WHERE diary_id=4");
  const detail = readQueryDetail(db, { kind: "entity", ref: { kind: "diary", id: "4" } });
  expect(detail.documents).toEqual([{ contentId: 11, createdAt: 101 }]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM diary_segments").get()).toEqual({ n: 0 });
});

it("来源被删除或身份时间不符时拒绝打开，同一编号不会串正文", () => {
  expect(() =>
    readQueryDetail(db, { kind: "entity", ref: { kind: "card", id: "1", createdAt: 99 } })
  ).toThrow("身份");
  db.exec("UPDATE articles SET is_delete=1 WHERE id=2");
  expect(() => readQueryDetail(db, { kind: "entity", ref: { kind: "article", id: "2" } })).toThrow(
    "不存在"
  );
  expect(() =>
    readQueryDetail(db, { kind: "content", ref: { contentId: 10, createdAt: 99 } })
  ).toThrow("身份");
});

it("仅有历史引用数而没有可寻址所属对象的正文不能打开", () => {
  db.exec(
    "INSERT INTO contents(id,create_time,update_time,content,ref_count) VALUES(99,99,99,'[]',1)"
  );
  expect(() =>
    readQueryDetail(db, { kind: "content", ref: { contentId: 99, createdAt: 99 } })
  ).toThrow("不存在");
  expect(
    readQueryDetail(db, { kind: "content", ref: { contentId: 10, createdAt: 100 } }).documents
  ).toEqual([{ contentId: 10, createdAt: 100 }]);
});

it("普通表按表与行共同定位正文，无正文行保持空态，查询表禁止伪装成普通行", () => {
  db.prepare(
    "INSERT INTO data_tables(id,create_time,update_time,columns,rows,ref_count) VALUES(1,30,30,'[]',?,1)"
  ).run(JSON.stringify([{ id: "shared-row", detailContentId: 10 }, { id: "empty-row" }]));
  const ref = { kind: "table-row", tableId: 1, rowId: "shared-row", createdAt: 30 } as const;
  expect(readQueryDetail(db, { kind: "entity", ref }).documents[0].contentId).toBe(10);
  expect(
    readQueryDetail(db, { kind: "entity", ref: { ...ref, rowId: "empty-row" } }).documents
  ).toEqual([]);
  expect(() => readQueryDetail(db, { kind: "entity", ref: { ...ref, tableId: 2 } })).toThrow(
    "不存在"
  );
  db.exec(
    "INSERT INTO data_table_queries(table_id,definition,revision,update_time) VALUES(1,'{}',1,1)"
  );
  expect(() => readQueryDetail(db, { kind: "entity", ref })).toThrow("不存在");
});
