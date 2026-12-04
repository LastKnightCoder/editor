import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  diffDataTableFtsSources,
  findDataTablesByDetailContentIds,
  reconcileDataTableRowsFts,
  reindexDataTableRowsFts,
  searchDataTableRows,
} from "../data-table-fts";

const SCHEMA_DIR = resolve(__dirname, "../../../../../../packages/db-schema/schema");
const MAIN_SQL = readFileSync(resolve(SCHEMA_DIR, "main.sql"), "utf8");
const INDEX_SQL = readFileSync(resolve(SCHEMA_DIR, "index.sql"), "utf8");

let mainDb: Database.Database;
let indexDb: Database.Database;
let clock = 5_000;

const slateJson = (text: string) =>
  JSON.stringify([{ type: "paragraph", children: [{ type: "formatted", text }] }]);

const insertContent = (rawJson: string) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO contents (create_time, update_time, content, count, ref_count) VALUES (?, ?, ?, 10, 1)`
      )
      .run(clock, clock++, rawJson).lastInsertRowid
  );

const insertArticle = (title: string, contentId: number) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO articles (create_time, update_time, title, author, content_id, tags, links, banner_bg, is_top, is_delete)
         VALUES (?, ?, ?, '', ?, '[]', '[]', '', 0, 0)`
      )
      .run(clock, clock++, title, contentId).lastInsertRowid
  );

const insertTable = (columns: unknown[], rows: unknown[], refCount = 1) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO data_tables (create_time, update_time, columns, rows, ref_count) VALUES (?, ?, ?, ?, ?)`
      )
      .run(clock, clock++, JSON.stringify(columns), JSON.stringify(rows), refCount).lastInsertRowid
  );

const insertDatabaseItem = (title: string, tableId: number, archived = 0) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO database_item (create_time, update_time, title, "desc", archived, pinned, data_table_id)
         VALUES (?, ?, ?, '', ?, 0, ?)`
      )
      .run(clock, clock++, title, archived, tableId).lastInsertRowid
  );

beforeEach(() => {
  mainDb = new Database(":memory:");
  mainDb.exec(MAIN_SQL);
  indexDb = new Database(":memory:");
  indexDb.exec(INDEX_SQL);
});

afterEach(() => {
  mainDb.close();
  indexDb.close();
});

describe("数据表行级 FTS 索引与全局检索", () => {
  it("索引主列、单选选项名、关联行标题、关联内容标题与行内正文，并按标题 > 属性 > 正文排序", async () => {
    const authorTableId = insertTable(
      [{ id: "name", title: "姓名", type: "text", isPrimary: true }],
      [{ id: "a1", name: "卡尔·纽波特" }]
    );
    insertDatabaseItem("作者库", authorTableId);

    const reviewContentId = insertContent(slateJson("书评正文"));
    const reviewArticleId = insertArticle("专注力复盘文章", reviewContentId);

    const rowBodyId = insertContent(slateJson("在安静的清晨进行两个小时无干扰的认知训练。"));
    const bookColumns = [
      { id: "title", title: "书名", type: "text", isPrimary: true },
      {
        id: "status",
        title: "状态",
        type: "select",
        config: { options: [{ id: "opt_done", name: "精读完结" }] },
      },
      {
        id: "author",
        title: "作者",
        type: "relation",
        config: { targetTableId: authorTableId, limit: "many" },
      },
      { id: "notes", title: "相关笔记", type: "content-link" },
    ];
    const bookTableId = insertTable(bookColumns, [
      {
        id: "b1",
        title: "深度工作",
        status: "opt_done",
        author: ["a1"],
        notes: [{ kind: "article", id: reviewArticleId }],
        detailContentId: rowBodyId,
      },
      {
        id: "b2",
        title: "工作方法论笔记",
        status: "opt_done",
        detailContentId: insertContent(slateJson("这里也提到了深度工作作为参考例子。")),
      },
    ]);
    const bookDbId = insertDatabaseItem("书单", bookTableId);

    const res = await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    expect(res.aborted).toBe(false);
    expect(res.indexedRows).toBe(3);
    expect(diffDataTableFtsSources(mainDb, indexDb)).toEqual([]);

    // 1. 搜主列：主列命中 b1 排在仅正文命中 b2 之前
    const byTitle = searchDataTableRows(mainDb, indexDb, { keyword: "深度工作" });
    expect(byTitle[0]).toMatchObject({
      type: "database-row",
      tableId: bookTableId,
      rowId: "b1",
      title: "深度工作",
      meta: "书单",
      owner: { kind: "database", databaseItemId: bookDbId },
    });
    expect(byTitle.map(r => r.rowId)).toContain("b2");

    // 2. 搜单选选项名（而非存储的 option id）
    const bySelect = searchDataTableRows(mainDb, indexDb, { keyword: "精读完结" });
    expect(bySelect.some(r => r.rowId === "b1" && r.snippet.includes("状态: 精读完结"))).toBe(true);

    // 3. 搜关联目标行标题
    const byRelation = searchDataTableRows(mainDb, indexDb, { keyword: "纽波特" });
    expect(byRelation.some(r => r.tableId === bookTableId && r.rowId === "b1")).toBe(true);
    expect(byRelation.find(r => r.tableId === bookTableId && r.rowId === "b1")?.snippet).toContain(
      "作者: 卡尔·纽波特"
    );

    // 4. 搜关联内容实时标题
    const byContentLink = searchDataTableRows(mainDb, indexDb, { keyword: "专注力复盘" });
    expect(byContentLink).toHaveLength(1);
    expect(byContentLink[0].snippet).toContain("相关笔记: 专注力复盘文章");

    // 5. 搜行内正文并返回命中上下文摘录
    const byBody = searchDataTableRows(mainDb, indexDb, { keyword: "无干扰的认知训练" });
    expect(byBody).toHaveLength(1);
    expect(byBody[0].rowId).toBe("b1");
    expect(byBody[0].snippet).toContain("认知训练");
  });

  it("跳过已归档数据库与查询数据库，并在行正文更新时增量刷新", async () => {
    const bodyId = insertContent(slateJson("旧正文关键词"));
    const cols = [{ id: "title", title: "标题", type: "text", isPrimary: true }];
    const activeTableId = insertTable(cols, [
      { id: "r1", title: "活跃记录", detailContentId: bodyId },
    ]);
    insertDatabaseItem("活跃库", activeTableId, 0);

    const archivedTableId = insertTable(cols, [{ id: "r2", title: "归档专属词条" }]);
    insertDatabaseItem("归档库", archivedTableId, 1);

    const queryTableId = insertTable(cols, [{ id: "r3", title: "查询专属词条" }]);
    insertDatabaseItem("查询库", queryTableId, 0);
    mainDb
      .prepare(
        `INSERT INTO data_table_queries (table_id, definition, revision, update_time)
         VALUES (?, '{}', 1, ?)`
      )
      .run(queryTableId, clock++);

    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "归档专属词条" })).toEqual([]);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "查询专属词条" })).toEqual([]);

    // 行正文更新后，findDataTablesByDetailContentIds 定位到该表并增量重索引
    mainDb
      .prepare(`UPDATE contents SET content = ?, update_time = ? WHERE id = ?`)
      .run(slateJson("全新替换后的检索词"), clock++, bodyId);
    expect(diffDataTableFtsSources(mainDb, indexDb)).toEqual([activeTableId]);
    expect(findDataTablesByDetailContentIds(mainDb, [bodyId])).toEqual([activeTableId]);

    reindexDataTableRowsFts(mainDb, indexDb, [activeTableId]);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "全新替换" })[0]?.rowId).toBe("r1");
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "旧正文关键词" })).toEqual([]);
  });

  it("精确解析文档内嵌表归属（不发生 tableId 子串误匹配）并支持未建索引时兜底搜索", async () => {
    const cols = [{ id: "title", title: "条目", type: "text", isPrimary: true }];
    const table1 = insertTable(cols, [{ id: "row-1", title: "一号表内嵌记录" }]);
    // 故意制造更高 id（如 10）验证 tableId=1 不会误匹配含 tableId:10 的文档
    let table10 = table1;
    while (table10 < table1 * 10) {
      table10 = insertTable(cols, []);
    }
    mainDb
      .prepare(`UPDATE data_tables SET rows = ?, update_time = ? WHERE id = ?`)
      .run(JSON.stringify([{ id: "row-10", title: "十号表记录" }]), clock++, table10);

    const doc10Content = insertContent(
      JSON.stringify([
        {
          type: "database",
          id: "n10",
          tableId: table10,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    insertArticle("承载十号表的文章", doc10Content);

    const doc1Content = insertContent(
      JSON.stringify([
        {
          type: "database",
          id: "n1",
          tableId: table1,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    const art1Id = insertArticle("承载一号表的文章", doc1Content);

    // 索引表为空时走兜底扫表依然能精确搜到并定位到文章 1
    const fallbackHits = searchDataTableRows(mainDb, indexDb, { keyword: "一号表内嵌记录" });
    expect(fallbackHits).toHaveLength(1);
    expect(fallbackHits[0]).toMatchObject({
      tableId: table1,
      rowId: "row-1",
      meta: "承载一号表的文章",
      owner: { kind: "entity", ref: { kind: "article", id: art1Id } },
    });

    // 建好 FTS 索引后结果一致
    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    const ftsHits = searchDataTableRows(mainDb, indexDb, { keyword: "一号表内嵌记录" });
    expect(ftsHits).toHaveLength(1);
    expect(ftsHits[0].owner).toEqual({ kind: "entity", ref: { kind: "article", id: art1Id } });
  });
});
