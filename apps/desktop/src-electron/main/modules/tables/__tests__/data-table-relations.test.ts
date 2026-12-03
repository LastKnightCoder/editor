import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";

vi.mock("electron");
vi.mock("../../video-note-index-queue");

import DataTableTable from "../data-table";
import DatabaseItemTable from "../database-item";
import DataTableQueryTable from "../data-table-query";
import { executeDatabaseCommand } from "../../database-command";
import { must } from "../../../test-support";
import type { ApplyDataTableChanges } from "@/types";

const TITLE = { id: "title", title: "名称", type: "text", isPrimary: true };

describe("数据表关联的写入维护", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
  });
  afterEach(() => db.close());

  const read = (id: number) => must(DataTableTable.getById(db, id));

  it("写行与查询更新经真实命令分发后，通知都发生在顶层提交之后", async () => {
    const table = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [{ id: "r", title: "原值" }],
    });
    const item = DatabaseItemTable.create(db, {
      title: "查询",
      query: { version: 1, language: "dsl", code: "TABLE title FROM cards" },
    });
    const observed: number[] = [];
    const broadcastAll = (_channel: string, message: unknown) => {
      expect(db.inTransaction).toBe(false);
      if (
        message &&
        typeof message === "object" &&
        "tableId" in message &&
        typeof message.tableId === "number"
      )
        observed.push(message.tableId);
    };
    const ctx = { broadcastAll, broadcastOthers: vi.fn() };
    await executeDatabaseCommand(
      db,
      DataTableTable.getListenEvents()["data-table:apply-changes"],
      db,
      { id: table.id, rows: { upsert: [{ id: "r", title: "新值" }], remove: [] } },
      ctx
    );
    await executeDatabaseCommand(
      db,
      DataTableQueryTable.getListenEvents()["data-table-query:update"],
      db,
      {
        tableId: item.dataTableId,
        expectedRevision: 1,
        definition: { version: 1, language: "dsl", code: "TABLE title FROM cards LIMIT 1" },
      },
      ctx
    );
    expect(observed).toEqual([table.id, item.dataTableId]);
    expect(read(table.id).rows[0].title).toBe("新值");
    expect(DataTableQueryTable.get(db, item.dataTableId)?.revision).toBe(2);
  });

  it("独立条目删除提交后通知所有订阅者，额外内嵌持有继续保留", async () => {
    const item = DatabaseItemTable.create(db, { title: "独立表" });
    DataTableTable.incrementRefCount(db, item.dataTableId);
    const messages: unknown[] = [];
    const broadcastAll = (channel: string, message: unknown) => {
      expect(db.inTransaction).toBe(false);
      expect(DatabaseItemTable.getById(db, item.id)).toBeNull();
      messages.push({ channel, message });
    };
    expect(
      await executeDatabaseCommand(
        db,
        DatabaseItemTable.getListenEvents()["database-item:delete"],
        db,
        item.id,
        {
          broadcastAll,
          broadcastOthers: vi.fn(),
        }
      )
    ).toBe(1);
    expect(read(item.dataTableId).refCount).toBe(1);
    expect(messages).toEqual([
      {
        channel: "query-database:changed",
        message: { databaseName: ":memory:", tableId: item.dataTableId, deletedItemId: item.id },
      },
    ]);
  });

  it("删除失败会回滚条目与表持有，且不发布已删除通知", async () => {
    const item = DatabaseItemTable.create(db, { title: "不能删" });
    db.exec(
      "CREATE TRIGGER reject_item_delete BEFORE DELETE ON database_item BEGIN SELECT RAISE(ABORT, 'delete rejected'); END"
    );
    const broadcastAll = vi.fn();
    await expect(
      executeDatabaseCommand(
        db,
        DatabaseItemTable.getListenEvents()["database-item:delete"],
        db,
        item.id,
        {
          broadcastAll,
          broadcastOthers: vi.fn(),
        }
      )
    ).rejects.toThrow("delete rejected");
    expect(DatabaseItemTable.getById(db, item.id)?.dataTableId).toBe(item.dataTableId);
    expect(read(item.dataTableId).refCount).toBe(1);
    expect(broadcastAll).not.toHaveBeenCalled();
  });
  const apply = (input: ApplyDataTableChanges) => {
    const table = read(input.id as number);
    return DataTableTable.applyChanges(db, {
      ...input,
      ...(input.columns ? { expectedColumns: table.columns } : {}),
      rows: {
        ...input.rows,
        expected:
          input.rows.expected ??
          input.rows.upsert.map(patch => {
            const row = table.rows.find(item => item.id === patch.id);
            return Object.fromEntries(
              Object.keys(patch).map(key => [key, key === "id" ? patch.id : (row?.[key] ?? null)])
            ) as typeof patch;
          }),
      },
    });
  };
  const cell = (id: number, rowId: string, columnId: string) =>
    read(id).rows.find(row => row.id === rowId)?.[columnId];
  const reverseOf = (id: number, columnId: string) =>
    (
      read(id).columns.find(column => column.id === columnId)?.config as {
        reverseColumnId?: string;
      }
    )?.reverseColumnId;

  /** 书单 → 作者，新建时带对方列名，即双向关联 */
  function booksAndAuthors() {
    const authors = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [
        { id: "a1", title: "村上春树" },
        { id: "a2", title: "刘慈欣" },
      ],
    });
    const books = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [
        { id: "b1", title: "挪威的森林" },
        { id: "b2", title: "三体" },
      ],
    });
    apply({
      id: books.id,
      columns: [
        TITLE,
        {
          id: "author",
          title: "作者",
          type: "relation",
          config: { targetTableId: authors.id, limit: "many", reverseTitle: "书单" },
        },
      ],
      rows: { upsert: [], remove: [] },
    });
    const reverse = must(reverseOf(books.id, "author"));
    return { authors: authors.id, books: books.id, reverse };
  }

  it("新建双向关联在对方建反向列，两边互记，对方列名取自建列时的输入", () => {
    const { authors, books, reverse } = booksAndAuthors();
    const reverseColumn = read(authors).columns.find(column => column.id === reverse);
    expect(reverseColumn).toMatchObject({
      title: "书单",
      type: "relation",
      config: { targetTableId: books, reverseColumnId: "author" },
    });
    expect(read(books).columns.find(column => column.id === "author")?.config).not.toHaveProperty(
      "reverseTitle"
    );
  });

  it("一边增删关联，另一边的反向列同步增删", () => {
    const { authors, books, reverse } = booksAndAuthors();
    apply({
      id: books,
      rows: {
        upsert: [
          { id: "b1", author: ["a1"] },
          { id: "b2", author: ["a1", "a2"] },
        ],
        remove: [],
      },
    });
    expect(cell(authors, "a1", reverse)).toEqual(["b1", "b2"]);
    expect(cell(authors, "a2", reverse)).toEqual(["b2"]);

    // 从反向那一侧移除，正向格子随之更新
    apply({
      id: authors,
      rows: { upsert: [{ id: "a1", [reverse]: ["b2"] }], remove: [] },
    });
    expect(cell(books, "b1", "author")).toEqual([]);
    expect(cell(books, "b2", "author")).toEqual(["a1", "a2"]);
  });

  it("删除目标行时清除所有指向它的关联，包括单向关联", () => {
    const { authors, books, reverse } = booksAndAuthors();
    const notes = DataTableTable.create(db, {
      columns: [
        TITLE,
        { id: "who", title: "人物", type: "relation", config: { targetTableId: authors } },
      ],
      rows: [{ id: "n1", title: "随笔", who: ["a1", "a2"] }],
    });
    apply({
      id: books,
      rows: { upsert: [{ id: "b1", author: ["a1", "a2"] }], remove: [] },
    });
    apply({ id: authors, rows: { upsert: [], remove: ["a1"] } });
    expect(cell(books, "b1", "author")).toEqual(["a2"]);
    expect(cell(notes.id, "n1", "who")).toEqual(["a2"]);

    // 删除来源行时，对方反向列里的它也被清掉
    apply({ id: books, rows: { upsert: [], remove: ["b1"] } });
    expect(cell(authors, "a2", reverse)).toEqual([]);
  });

  it("删除双向关联列后，对方反向列降为单向并保留已有数据", () => {
    const { authors, books, reverse } = booksAndAuthors();
    apply({
      id: books,
      rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] },
    });
    apply({
      id: books,
      columns: [TITLE],
      rows: { upsert: [], remove: [] },
    });
    expect(reverseOf(authors, reverse)).toBeUndefined();
    expect(cell(authors, "a1", reverse)).toEqual(["b1"]);
  });

  it("关联格子只保留目标表现存的行，只关联一行时截断", () => {
    const { authors, books } = booksAndAuthors();
    const single = DataTableTable.create(db, {
      columns: [
        TITLE,
        {
          id: "lead",
          title: "主角",
          type: "relation",
          config: { targetTableId: authors, limit: "one" },
        },
      ],
      rows: [{ id: "s1", title: "x" }],
    });
    apply({
      id: books,
      rows: { upsert: [{ id: "b1", author: ["missing", "a2"] }], remove: [] },
    });
    apply({
      id: single.id,
      rows: { upsert: [{ id: "s1", lead: ["a1", "a2"] }], remove: [] },
    });
    expect(cell(books, "b1", "author")).toEqual(["a2"]);
    expect(cell(single.id, "s1", "lead")).toEqual(["a1"]);
  });

  it("要求存在的关联行在提交前被删时，源表修改整笔回滚", () => {
    const { authors, books } = booksAndAuthors();
    const before = read(books);
    apply({ id: authors, rows: { upsert: [], remove: ["a2"] } });
    const broadcastAll = vi.fn();
    expect(() =>
      DataTableTable.applyChanges(
        db,
        {
          id: books,
          requiredRelationTargets: [{ tableId: authors, rowIds: ["a2"] }],
          rows: { upsert: [{ id: "b1", title: "不应保存", author: ["a2"] }], remove: [] },
        },
        { broadcastAll, broadcastOthers: vi.fn() }
      )
    ).toThrow("DATA_TABLE_CONFLICT");
    expect(read(books).rows).toEqual(before.rows);
    expect(broadcastAll).not.toHaveBeenCalled();
  });

  it("要求存在的目标表已退役时拒绝新增关联，同批自关联新行仍可提交", () => {
    const { authors, books } = booksAndAuthors();
    DataTableTable.remove(db, authors);
    expect(() =>
      DataTableTable.applyChanges(db, {
        id: books,
        requiredRelationTargets: [{ tableId: authors, rowIds: ["a1"] }],
        rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] },
      })
    ).toThrow("DATA_TABLE_CONFLICT");
    const self = DataTableTable.create(db, { columns: [TITLE], rows: [] });
    DataTableTable.applyChanges(db, {
      id: self.id,
      columns: [
        TITLE,
        { id: "rel", title: "自关联", type: "relation", config: { targetTableId: self.id } },
      ],
      expectedColumns: self.columns,
      requiredRelationTargets: [{ tableId: self.id, rowIds: ["b"] }],
      rows: { upsert: [{ id: "a", rel: ["b"] }, { id: "b" }], remove: [], inserted: ["a", "b"] },
    });
    expect(cell(self.id, "a", "rel")).toEqual(["b"]);
  });

  it("自关联的双向列建在同一张表，两列互相同步", () => {
    const tasks = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [
        { id: "t1", title: "写初稿" },
        { id: "t2", title: "改稿" },
      ],
    });
    apply({
      id: tasks.id,
      columns: [
        TITLE,
        {
          id: "before",
          title: "前置",
          type: "relation",
          config: { targetTableId: tasks.id, reverseTitle: "后续" },
        },
      ],
      rows: { upsert: [], remove: [] },
    });
    const after = must(reverseOf(tasks.id, "before"));
    apply({
      id: tasks.id,
      rows: { upsert: [{ id: "t2", before: ["t1"] }], remove: [] },
    });
    expect(cell(tasks.id, "t1", after)).toEqual(["t2"]);
  });

  it("过期整表和关联格子保存均拒绝覆盖刚同步的关联", () => {
    const { authors, books, reverse } = booksAndAuthors();
    const stale = read(authors);
    apply({ id: books, rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] } });
    expect(() =>
      DataTableTable.update(db, {
        ...stale,
        expected: { columns: stale.columns, rows: stale.rows },
      })
    ).toThrow("DATA_TABLE_CONFLICT");
    expect(() => DataTableTable.update(db, stale)).toThrow("DATA_TABLE_CONFLICT");
    expect(() =>
      DataTableTable.applyChanges(db, {
        id: authors,
        rows: {
          upsert: [{ id: "a1", [reverse]: ["b2"] }],
          expected: [{ id: "a1", [reverse]: null }],
          remove: [],
        },
      })
    ).toThrow("DATA_TABLE_CONFLICT");
    expect(cell(books, "b1", "author")).toEqual(["a1"]);
    expect(cell(authors, "a1", reverse)).toEqual(["b1"]);
  });

  it("从反向端突破单行限制时整笔回滚", () => {
    const { authors, books, reverse } = booksAndAuthors();
    const columns = read(books).columns.map(column =>
      column.id === "author"
        ? { ...column, config: { ...(column.config as object), limit: "one" } }
        : column
    );
    apply({ id: books, columns, rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] } });
    expect(() =>
      apply({ id: authors, rows: { upsert: [{ id: "a2", [reverse]: ["b1"] }], remove: [] } })
    ).toThrow("RELATION_LIMIT");
    expect(cell(books, "b1", "author")).toEqual(["a1"]);
    expect(cell(authors, "a2", reverse)).toBeUndefined();
  });

  it.each(["delete", "type"])("撤销关联列的 %s 后恢复反向端编辑", action => {
    const { authors, books, reverse } = booksAndAuthors();
    apply({ id: books, rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] } });
    const original = read(books);
    apply({
      id: books,
      columns:
        action === "delete"
          ? [TITLE]
          : original.columns.map(c =>
              c.id === "author" ? { ...c, type: "text", config: undefined } : c
            ),
      rows: { upsert: [], remove: [] },
    });
    apply({
      id: books,
      columns: original.columns,
      rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] },
    });
    apply({ id: authors, rows: { upsert: [{ id: "a1", [reverse]: [] }], remove: [] } });
    expect(cell(books, "b1", "author")).toEqual([]);
  });

  it("新建自关联列的同一次提交填值，两端同步且删除不被遍历重新加入", () => {
    const table = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [{ id: "t1" }, { id: "t2" }, { id: "t3" }],
    });
    apply({
      id: table.id,
      columns: [
        TITLE,
        {
          id: "rel",
          title: "前置",
          type: "relation",
          config: { targetTableId: table.id, reverseTitle: "后续" },
        },
      ],
      rows: {
        upsert: [
          { id: "t2", rel: ["t1"] },
          { id: "t3", rel: ["t1", "t2"] },
        ],
        remove: [],
      },
    });
    const reverse = must(reverseOf(table.id, "rel"));
    expect(cell(table.id, "t1", reverse)).toEqual(["t2", "t3"]);
    apply({
      id: table.id,
      rows: {
        upsert: [
          { id: "t2", rel: [] },
          { id: "t3", rel: ["t2"] },
        ],
        remove: [],
      },
    });
    expect(cell(table.id, "t1", reverse)).toEqual([]);
    expect(cell(table.id, "t2", reverse)).toEqual(["t3"]);
  });

  it("普通列改为双向关联时建立反向列并同步同次提交的值", () => {
    const target = DataTableTable.create(db, { columns: [TITLE], rows: [{ id: "a" }] });
    const table = DataTableTable.create(db, {
      columns: [TITLE, { id: "rel", title: "备注", type: "text" }],
      rows: [{ id: "b" }],
    });
    apply({
      id: table.id,
      columns: [
        TITLE,
        {
          id: "rel",
          title: "关联",
          type: "relation",
          config: { targetTableId: target.id, reverseTitle: "反向" },
        },
      ],
      rows: { upsert: [{ id: "b", rel: ["a"] }], remove: [] },
    });
    expect(cell(target.id, "a", must(reverseOf(table.id, "rel")))).toEqual(["b"]);
  });

  it("删行清理不依赖列 JSON 的空白，也不会把相同前缀的目标编号当成同一表", () => {
    const { authors, books } = booksAndAuthors();
    const unrelated = DataTableTable.create(db, {
      columns: [
        TITLE,
        { id: "ref", title: "Ref", type: "relation", config: { targetTableId: authors * 10 } },
      ],
      rows: [{ id: "n", ref: ["a1"] }],
    });
    apply({ id: books, rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] } });
    db.prepare("UPDATE data_tables SET columns=? WHERE id=?").run(
      JSON.stringify(read(books).columns, null, 2),
      books
    );
    apply({ id: authors, rows: { upsert: [], remove: ["a1"] } });
    expect(cell(books, "b1", "author")).toEqual([]);
    expect(cell(unrelated.id, "n", "ref")).toEqual(["a1"]);
  });

  it("删除影响读取真实单向入链与正文，普通详情调用仍保持兼容", () => {
    const target = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [{ id: "a", detailContentId: 41 }, { id: "b" }],
    });
    const source = DataTableTable.create(db, {
      columns: [
        TITLE,
        { id: "ref", title: "引用", type: "relation", config: { targetTableId: target.id } },
      ],
      rows: [
        { id: "s1", ref: ["a"] },
        { id: "s2", ref: ["a"] },
      ],
    });
    db.prepare(
      "INSERT INTO database_item (id, create_time, update_time, title, desc, archived, pinned, data_table_id) VALUES (?, 0, 0, ?, '[]', 0, 0, ?)"
    ).run(1, "来源表", source.id);
    expect(DataTableTable.getDetail(db, target.id).deleteImpact).toBeUndefined();
    expect(DataTableTable.getDetail(db, target.id, ["a", "b"]).deleteImpact).toEqual({
      bodyCount: 1,
      relationRowCount: 1,
      relationTables: ["来源表"],
    });
    expect(read(source.id).rows.map(row => row.ref)).toEqual([["a"], ["a"]]);
  });
});
