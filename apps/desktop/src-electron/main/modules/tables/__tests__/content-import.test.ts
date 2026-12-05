// @vitest-environment node
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import ContentImportTable from "../content-import";
import ContentTable from "../content";
import {
  openImportTable,
  appendImportRows,
  closeImportTables,
} from "../../../services/import-table-stage";

vi.mock("electron");
vi.mock("../../video-note-index-queue");

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
});
afterEach(() => {
  closeImportTables(db);
  db.close();
});

it("creates an independently owned editable body and returns the committed revision", async () => {
  const contract = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const paragraph = {
    type: "paragraph" as const,
    collabId: "imported-block",
    tauContract: contract.id,
    children: [{ type: "formatted" as const, text: "正文🙂" }],
  };
  const receipt = ContentImportTable.create(db, {
    target: "article",
    title: "复杂笔记",
    tags: ["迁入"],
    content: [paragraph],
    contracts: { [contract.id]: contract.contract },
  });
  expect(Object.hasOwn(receipt, "content")).toBe(false);
  const body = ContentTable.getContentById(db, receipt.contentId);
  expect(body?.revision).toBe(receipt.revision);
  expect(
    body?.content[0] && "children" in body.content[0] ? body.content[0].children : undefined
  ).toEqual([{ type: "formatted", text: "正文🙂" }]);
  expect(body?.refCount).toBe(1);
  ContentImportTable.undo(db, receipt);
  expect(db.prepare("SELECT id FROM articles").all()).toEqual([]);
  expect(ContentTable.getContentById(db, receipt.contentId)).toEqual({ ...body, refCount: 0 });
});

it("rolls back the database, table, view and operation records when initial row writing fails", async () => {
  db.exec(
    "CREATE TRIGGER reject_import_rows BEFORE UPDATE OF rows ON data_tables BEGIN SELECT RAISE(ABORT,'row failure'); END;"
  );
  const stage = openImportTable(db, { title: "外部表格", headers: ["姓名"] });
  appendImportRows(db, stage, [["甲"]]);
  await expect(ContentImportTable.finishTable(db, stage)).rejects.toThrow("row failure");
  for (const table of ["database_item", "data_tables", "data_table_views", "operation"]) {
    expect(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
  }
});

it("refuses undo after library identity or object creation identity changes", () => {
  const receipt = ContentImportTable.createProject(db, "迁入项目");
  expect(() => ContentImportTable.undo(db, { ...receipt, sourceId: "another-library" })).toThrow(
    "另一份"
  );
  expect(() =>
    ContentImportTable.undo(db, { ...receipt, createdAt: receipt.createdAt + 1 })
  ).toThrow("身份");
  expect(db.prepare("SELECT title FROM project WHERE id=?").get(receipt.id)).toEqual({
    title: "迁入项目",
  });
  ContentImportTable.undo(db, receipt);
  ContentImportTable.undo(db, receipt);
  expect(db.prepare("SELECT id FROM project").all()).toEqual([]);
});

it("commits streamed CSV pages as one database while preserving cells and empty strings", async () => {
  const stage = openImportTable(db, { title: "多页表格", headers: ["姓名", "备注"] });
  appendImportRows(db, stage, [
    ["甲", "多\n行"],
    ["乙", ""],
  ]);
  appendImportRows(db, stage, [["丙", '"引号",逗号']]);
  expect(db.prepare("SELECT id FROM database_item").all()).toEqual([]);
  const receipt = await ContentImportTable.finishTable(db, stage);
  const table = db
    .prepare(
      "SELECT t.columns,t.rows FROM data_tables t JOIN database_item i ON i.data_table_id=t.id WHERE i.id=?"
    )
    .get(receipt.id) as { columns: string; rows: string };
  const columns: { id: string }[] = JSON.parse(table.columns);
  const rows: Record<string, string>[] = JSON.parse(table.rows);
  expect(rows.map(row => columns.map(column => row[column.id]))).toEqual([
    ["甲", "多\n行"],
    ["乙", ""],
    ["丙", '"引号",逗号'],
  ]);
  ContentImportTable.undo(db, receipt);
  expect(db.prepare("SELECT id FROM database_item").all()).toEqual([]);
  // Imported tables use the same deferred release contract as ordinary database deletion.
  expect(
    db
      .prepare(
        "SELECT t.ref_count FROM data_tables t JOIN data_table_pending_releases p ON p.table_id=t.id"
      )
      .all()
  ).toEqual([{ ref_count: 0 }]);
});

it("rejects malformed streamed rows without creating a partial business object", () => {
  const stage = openImportTable(db, { title: "错误表格", headers: ["姓名", "备注"] });
  expect(() => appendImportRows(db, stage, [["甲"]])).toThrow("无效");
  expect(db.prepare("SELECT id FROM database_item").all()).toEqual([]);
});

it("does not overwrite a real user edit when import link backfill uses an older revision", async () => {
  const contract = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const content = [
    {
      type: "paragraph" as const,
      collabId: "block",
      tauContract: contract.id,
      children: [{ type: "formatted" as const, text: "原稿" }],
    },
  ];
  const receipt = ContentImportTable.create(db, {
    target: "article",
    title: "笔记",
    tags: [],
    content,
    contracts: { [contract.id]: contract.contract },
  });
  const saved = ContentTable.getContentById(db, receipt.contentId)!;
  const edited = structuredClone(saved.content);
  (edited[0] as { children: { text: string }[] }).children[0].text = "用户修改";
  ContentTable.updateContent(db, receipt.contentId, {
    content: edited,
    contracts: saved.contracts,
    expectedRevision: receipt.revision,
  });
  expect(() =>
    ContentTable.updateContent(db, receipt.contentId, {
      content: saved.content,
      contracts: saved.contracts,
      expectedRevision: receipt.revision,
    })
  ).toThrow("修订冲突");
  expect(JSON.stringify(ContentTable.getContentById(db, receipt.contentId)?.content)).toContain(
    "用户修改"
  );
});

it("imports into an existing project parent and undo preserves the surrounding project", () => {
  const project = ContentImportTable.createProject(db, "原项目");
  const other = ContentImportTable.createProject(db, "其他项目");
  const parent = ContentImportTable.create(db, {
    target: "project",
    projectId: project.id,
    title: "原目录",
    tags: [],
    content: [],
    contracts: {},
  });
  const imported = ContentImportTable.create(db, {
    target: "project",
    projectId: project.id,
    parentItemId: parent.id,
    title: "导入文档",
    tags: [],
    content: [],
    contracts: {},
  });
  expect(
    JSON.parse(
      String(
        (
          db.prepare("SELECT children FROM project_item WHERE id=?").get(parent.id) as {
            children: string;
          }
        ).children
      )
    )
  ).toContain(imported.id);
  expect(() =>
    ContentImportTable.create(db, {
      target: "project",
      projectId: other.id,
      parentItemId: parent.id,
      title: "错误位置",
      tags: [],
      content: [],
      contracts: {},
    })
  ).toThrow("不属于");
  ContentImportTable.undo(db, imported);
  expect(db.prepare("SELECT title FROM project_item WHERE id=?").get(parent.id)).toEqual({
    title: "原目录",
  });
  expect(db.prepare("SELECT title FROM project WHERE id=?").get(project.id)).toEqual({
    title: "原项目",
  });
  expect(db.prepare("SELECT id FROM project_item WHERE id=?").get(imported.id)).toBeUndefined();
});

it("stores source dates and properties with the body and rolls back malformed origins", () => {
  const origin = {
    importerId: "tau:google-keep",
    sourceId: "note.json",
    createdAt: 1690514467150,
    updatedAt: 1690864183842,
    properties: { color: "BLUE", isPinned: true },
  };
  const receipt = ContentImportTable.create(db, {
    target: "article",
    title: "Keep",
    tags: [],
    content: [],
    contracts: {},
    origin,
  });
  expect(ContentTable.getContentById(db, receipt.contentId)?.importOrigin).toEqual(origin);
  expect(() =>
    ContentImportTable.create(db, {
      target: "article",
      title: "错误",
      tags: [],
      content: [],
      contracts: {},
      origin: { ...origin, properties: { invalid: Number.NaN } },
    })
  ).toThrow("JSON");
  expect(db.prepare("SELECT title FROM articles ORDER BY id").all()).toEqual([{ title: "Keep" }]);
  ContentImportTable.undo(db, receipt);
  expect(ContentTable.getContentById(db, receipt.contentId)?.importOrigin).toEqual(origin);
});

it("commits missing and duplicate checklist identities before task projection observes the body", async () => {
  const paragraph = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    kind: "block",
    dataVersion: 1,
  });
  const list = await prepareContentContract("host.list", {
    type: "check-list",
    kind: "block",
    dataVersion: 1,
  });
  const item = await prepareContentContract("host.item", {
    type: "check-list-item",
    kind: "block",
    dataVersion: 1,
  });
  const makeParagraph = (index: number) => ({
    type: "paragraph" as const,
    collabId: `text-${index}`,
    tauContract: paragraph.id,
    children: [{ type: "formatted" as const, text: `任务${index}` }],
  });
  const children = [undefined, "same", "same"].map((taskId, index) => {
    const paragraphs: [ReturnType<typeof makeParagraph>] = [makeParagraph(index)];
    return {
      type: "check-list-item" as const,
      checked: false,
      taskId,
      collabId: `item-${index}`,
      tauContract: item.id,
      children: paragraphs,
    };
  });
  const checklist = {
    type: "check-list" as const,
    collabId: "list",
    tauContract: list.id,
    children,
  };
  const receipt = ContentImportTable.create(db, {
    target: "article",
    title: "真实清单结构",
    tags: [],
    content: [checklist],
    contracts: {
      [paragraph.id]: paragraph.contract,
      [list.id]: list.contract,
      [item.id]: item.contract,
    },
  });
  const projected = db
    .prepare("SELECT task_id FROM document_task_identities WHERE content_id=?")
    .all(receipt.contentId) as { task_id: string }[];
  expect(projected).toHaveLength(3);
  expect(new Set(projected.map(row => row.task_id)).size).toBe(3);
  expect(projected.every(row => row.task_id.length > 0)).toBe(true);
  expect(
    db
      .prepare("SELECT reason FROM document_task_projection_errors WHERE content_id=?")
      .all(receipt.contentId)
  ).toEqual([]);
});

const invalidMetadata: {
  name: string;
  value: import("@tau/db-schema/content-import").ContentImportMetadata;
}[] = [
  { name: "non-finite JSON", value: { properties: { invalid: Infinity } } },
  { name: "UTF-8 byte budget", value: { properties: { value: "汉".repeat(90000) } } },
  { name: "out-of-range source date", value: { createdAt: Number.MAX_SAFE_INTEGER } },
  { name: "fractional source milliseconds", value: { updatedAt: 0.5 } },
];
it.each(invalidMetadata)("rejects invalid source metadata atomically: $name", ({ value }) => {
  expect(() =>
    ContentImportTable.create(db, {
      target: "article",
      title: "无效来源",
      tags: [],
      content: [],
      contracts: {},
      origin: { importerId: "tau:source", sourceId: "source", ...value },
    })
  ).toThrow();
  expect(db.prepare("SELECT id FROM articles").all()).toEqual([]);
  expect(db.prepare("SELECT id FROM contents").all()).toEqual([]);
});
