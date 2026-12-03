import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const { cleanup, retain, releaseDeferred } = vi.hoisted(() => ({
  cleanup: vi.fn(),
  retain: vi.fn(),
  releaseDeferred: vi.fn(),
}));
// 业务正文投影间接加载到 Electron 与视频笔记队列
vi.mock("electron");
vi.mock("../video-note-index-queue");
vi.mock("../tables/content", () => ({
  default: { deleteContent: cleanup, retain, releaseDeferred },
}));
import DataTableTable from "../tables/data-table";
import { must } from "../../test-support";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  cleanup.mockClear();
  retain.mockClear();
  releaseDeferred.mockClear();
  db.exec(`CREATE TABLE data_tables (id INTEGER PRIMARY KEY, create_time INTEGER, update_time INTEGER,
    columns TEXT, rows TEXT, active_view_id INTEGER, ref_count INTEGER);
    CREATE TABLE data_table_views (id INTEGER PRIMARY KEY, table_id INTEGER, sort_order INTEGER, config TEXT, update_time INTEGER);
    CREATE TABLE operation (id INTEGER PRIMARY KEY, operation_time INTEGER, operation_id INTEGER,
    operation_content_type TEXT, operation_action TEXT);`);
  db.exec(
    "CREATE TABLE data_table_queries (table_id INTEGER PRIMARY KEY, definition TEXT, revision INTEGER, update_time INTEGER)"
  );
  db.prepare("INSERT INTO data_tables VALUES (1, 11, 22, ?, ?, 8, 1)").run(
    JSON.stringify([{ id: "title", type: "text", title: "名称", width: 600 }]),
    JSON.stringify([
      { id: "r", title: "新实例保存的标题" },
      { id: "s", title: "其他行" },
    ])
  );
});
afterEach(() => db.close());

const attach = () =>
  DataTableTable.patchRow(db, {
    tableId: 1,
    rowId: "r",
    patch: { detailContentId: 71 },
    expected: { detailContentId: null },
  });

it("晚到正文只合并字段补丁，保留新实例的标题、其他行、列配置和活动视图", () => {
  db.exec("BEGIN");
  expect(attach()).toBe(true);
  expect(retain).toHaveBeenCalledExactlyOnceWith(db, 71);
  db.exec("COMMIT");
  const table = must(DataTableTable.getById(db, 1), "DataTableTable.getById(db, 1)");
  expect(table.rows).toEqual([
    { id: "r", title: "新实例保存的标题", detailContentId: 71 },
    { id: "s", title: "其他行" },
  ]);
  expect(table.columns[0].width).toBe(600);
  expect(table.activeViewId).toBe(8);
});

it("新实例已删除行时拒绝补丁，不恢复行", () => {
  db.prepare("UPDATE data_tables SET rows = ? WHERE id = 1").run(
    JSON.stringify([{ id: "s", title: "其他行" }])
  );
  expect(attach()).toBe(false);
  expect(must(DataTableTable.getById(db, 1), "DataTableTable.getById(db, 1)").rows).toEqual([
    { id: "s", title: "其他行" },
  ]);
});

it("目标字段已被新实例修改时拒绝旧草稿，已有正文不被替换", () => {
  expect(
    DataTableTable.patchRow(db, {
      tableId: 1,
      rowId: "r",
      patch: { title: "旧实例草稿" },
      expected: { title: "旧标题" },
    })
  ).toBe(false);
  expect(attach()).toBe(true);
  expect(
    DataTableTable.patchRow(db, {
      tableId: 1,
      rowId: "r",
      patch: { detailContentId: 72 },
      expected: { detailContentId: 0 },
    })
  ).toBe(false);
  expect(
    must(DataTableTable.getById(db, 1), "DataTableTable.getById(db, 1)").rows[0]
  ).toMatchObject({
    title: "新实例保存的标题",
    detailContentId: 71,
  });
});

it("表已删除、字段已删除或缺少预期值时拒绝写入", () => {
  expect(
    DataTableTable.patchRow(db, {
      tableId: 1,
      rowId: "r",
      patch: { removed: "草稿" },
      expected: { removed: null },
    })
  ).toBe(false);
  expect(
    DataTableTable.patchRow(db, { tableId: 1, rowId: "r", patch: { title: "草稿" }, expected: {} })
  ).toBe(false);
  db.exec("UPDATE data_tables SET ref_count = 0 WHERE id = 1");
  expect(attach()).toBe(false);
});

it("晚到补丁先落库，新实例随后编辑的差量仍保留正文引用和活动视图", () => {
  expect(attach()).toBe(true);
  const table = must(
    DataTableTable.applyChanges(db, {
      id: 1,
      rows: { upsert: [{ id: "r", title: "随后编辑的标题" }], remove: [] },
    }),
    "DataTableTable.applyChanges"
  );
  expect(table.rows[0]).toMatchObject({ title: "随后编辑的标题", detailContentId: 71 });
  expect(table.activeViewId).toBe(8);
  expect(table.columns[0].width).toBe(600);
});

it("常规删除把行正文交给延迟回收，旧实例的后续编辑不恢复行", () => {
  expect(attach()).toBe(true);
  DataTableTable.applyChanges(db, { id: 1, rows: { upsert: [], remove: ["r"] } });
  expect(releaseDeferred).toHaveBeenCalledExactlyOnceWith(db, 71);
  expect(cleanup).not.toHaveBeenCalled();
  const table = must(
    DataTableTable.applyChanges(db, {
      id: 1,
      rows: { upsert: [{ id: "r", title: "旧编辑" }], remove: [] },
    }),
    "DataTableTable.applyChanges"
  );
  expect(table.rows.map(row => row.id)).toEqual(["s"]);
});

it("只允许显式新增行，列修改与行差量不改写其他最新字段", () => {
  expect(attach()).toBe(true);
  const table = must(
    DataTableTable.applyChanges(db, {
      id: 1,
      columns: [{ id: "title", title: "名称", type: "text", width: 720 }],
      rows: { upsert: [{ id: "new", title: "新增" }], remove: [], inserted: ["new"] },
    }),
    "DataTableTable.applyChanges"
  );
  expect(table.rows[0].detailContentId).toBe(71);
  expect(table.rows[2]).toEqual({ id: "new", title: "新增" });
  expect(table.columns[0].width).toBe(720);
});

it("只改行也校验列基线，列已改型时整笔拒绝", () => {
  const before = must(DataTableTable.getById(db, 1));
  db.prepare("UPDATE data_tables SET columns = ? WHERE id = 1").run(
    JSON.stringify([{ ...before.columns[0], type: "number" }])
  );
  expect(() =>
    DataTableTable.applyChanges(db, {
      id: 1,
      expectedColumns: before.columns,
      rows: {
        upsert: [{ id: "r", title: "不能写进数字列" }],
        expected: [{ id: "r", title: before.rows[0].title }],
        remove: [],
      },
    })
  ).toThrow("DATA_TABLE_CONFLICT");
  expect(must(DataTableTable.getById(db, 1)).rows).toEqual(before.rows);
});

it("空字段被并发填写后拒绝覆盖，独立字段差量仍能合并", () => {
  const before = must(DataTableTable.getById(db, 1));
  db.prepare("UPDATE data_tables SET columns = ? WHERE id = 1").run(
    JSON.stringify([...before.columns, { id: "n", title: "数量", type: "number" }])
  );
  DataTableTable.applyChanges(db, { id: 1, rows: { upsert: [{ id: "r", n: 1 }], remove: [] } });
  expect(() =>
    DataTableTable.applyChanges(db, {
      id: 1,
      rows: {
        upsert: [{ id: "r", n: 2 }],
        expected: [{ id: "r", n: null }],
        remove: [],
      },
    })
  ).toThrow("DATA_TABLE_CONFLICT");
  const saved = must(
    DataTableTable.applyChanges(db, {
      id: 1,
      rows: {
        upsert: [{ id: "r", title: "独立修改" }],
        expected: [{ id: "r", title: before.rows[0].title }],
        remove: [],
      },
    })
  );
  expect(saved.rows[0]).toMatchObject({ title: "独立修改", n: 1 });
});

it("有基线的行已删除或已修改时，更新和删除都拒绝过期请求", () => {
  const before = must(DataTableTable.getById(db, 1)).rows[0];
  DataTableTable.applyChanges(db, {
    id: 1,
    rows: { upsert: [{ id: "r", title: "新编辑" }], remove: [] },
  });
  expect(() =>
    DataTableTable.applyChanges(db, {
      id: 1,
      rows: { upsert: [], remove: ["r"], expected: [before] },
    })
  ).toThrow("DATA_TABLE_CONFLICT");
  DataTableTable.applyChanges(db, { id: 1, rows: { upsert: [], remove: ["r"] } });
  expect(() =>
    DataTableTable.applyChanges(db, {
      id: 1,
      rows: { upsert: [{ id: "r", title: "迟到" }], remove: [], expected: [before] },
    })
  ).toThrow("DATA_TABLE_CONFLICT");
  expect(must(DataTableTable.getById(db, 1)).rows.map(row => row.id)).toEqual(["s"]);
});
