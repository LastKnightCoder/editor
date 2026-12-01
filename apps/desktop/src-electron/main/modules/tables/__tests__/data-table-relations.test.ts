import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";

vi.mock("electron");
vi.mock("../../video-note-index-queue");

import DataTableTable from "../data-table";
import { must } from "../../../test-support";

const TITLE = { id: "title", title: "名称", type: "text", isPrimary: true };

describe("数据表关联的写入维护", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
  });
  afterEach(() => db.close());

  const read = (id: number) => must(DataTableTable.getById(db, id));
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
    DataTableTable.applyChanges(db, {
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
    DataTableTable.applyChanges(db, {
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
    DataTableTable.applyChanges(db, {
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
    DataTableTable.applyChanges(db, {
      id: books,
      rows: { upsert: [{ id: "b1", author: ["a1", "a2"] }], remove: [] },
    });
    DataTableTable.applyChanges(db, { id: authors, rows: { upsert: [], remove: ["a1"] } });
    expect(cell(books, "b1", "author")).toEqual(["a2"]);
    expect(cell(notes.id, "n1", "who")).toEqual(["a2"]);

    // 删除来源行时，对方反向列里的它也被清掉
    DataTableTable.applyChanges(db, { id: books, rows: { upsert: [], remove: ["b1"] } });
    expect(cell(authors, "a2", reverse)).toEqual([]);
  });

  it("删除双向关联列后，对方反向列降为单向并保留已有数据", () => {
    const { authors, books, reverse } = booksAndAuthors();
    DataTableTable.applyChanges(db, {
      id: books,
      rows: { upsert: [{ id: "b1", author: ["a1"] }], remove: [] },
    });
    DataTableTable.applyChanges(db, {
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
    DataTableTable.applyChanges(db, {
      id: books,
      rows: { upsert: [{ id: "b1", author: ["missing", "a2"] }], remove: [] },
    });
    DataTableTable.applyChanges(db, {
      id: single.id,
      rows: { upsert: [{ id: "s1", lead: ["a1", "a2"] }], remove: [] },
    });
    expect(cell(books, "b1", "author")).toEqual(["a2"]);
    expect(cell(single.id, "s1", "lead")).toEqual(["a1"]);
  });

  it("自关联的双向列建在同一张表，两列互相同步", () => {
    const tasks = DataTableTable.create(db, {
      columns: [TITLE],
      rows: [
        { id: "t1", title: "写初稿" },
        { id: "t2", title: "改稿" },
      ],
    });
    DataTableTable.applyChanges(db, {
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
    DataTableTable.applyChanges(db, {
      id: tasks.id,
      rows: { upsert: [{ id: "t2", before: ["t1"] }], remove: [] },
    });
    expect(cell(tasks.id, "t1", after)).toEqual(["t2"]);
  });
});
