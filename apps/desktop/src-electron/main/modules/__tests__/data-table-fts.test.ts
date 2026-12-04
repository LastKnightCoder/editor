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

  it("关联目标行或关联文章改名后，对账经 deps_signature 失效引用表并刷新可搜词", async () => {
    const targetTableId = insertTable(
      [{ id: "name", title: "名称", type: "text", isPrimary: true }],
      [{ id: "t1", name: "Quasarold" }]
    );
    insertDatabaseItem("目标库", targetTableId);

    const artContentId = insertContent(slateJson("正文"));
    const artId = insertArticle("旧文章标题Alpha", artContentId);

    const refTableId = insertTable(
      [
        { id: "title", title: "记录", type: "text", isPrimary: true },
        {
          id: "rel",
          title: "关联行",
          type: "relation",
          config: { targetTableId, limit: "many" },
        },
        { id: "links", title: "关联内容", type: "content-link" },
      ],
      [{ id: "r1", title: "引用记录", rel: ["t1"], links: [{ kind: "article", id: artId }] }]
    );
    insertDatabaseItem("引用库", refTableId);

    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    expect(
      searchDataTableRows(mainDb, indexDb, { keyword: "Quasarold" }).map(r => r.tableId)
    ).toContain(refTableId);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "旧文章标题Alpha" })).toHaveLength(1);

    // 1. 修改关联目标表行标题（不改引用表自身）
    mainDb
      .prepare(`UPDATE data_tables SET rows = ?, update_time = ? WHERE id = ?`)
      .run(JSON.stringify([{ id: "t1", name: "Pulsarnew" }]), clock++, targetTableId);
    expect(diffDataTableFtsSources(mainDb, indexDb)).toEqual(
      expect.arrayContaining([targetTableId, refTableId])
    );

    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    expect(
      searchDataTableRows(mainDb, indexDb, { keyword: "Pulsarnew" }).map(r => r.tableId)
    ).toContain(refTableId);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "Quasarold" })).toEqual([]);

    // 2. 修改关联文章标题（不改引用表自身）
    mainDb
      .prepare(`UPDATE articles SET title = ?, update_time = ? WHERE id = ?`)
      .run("新文章标题Beta", clock++, artId);
    expect(diffDataTableFtsSources(mainDb, indexDb)).toEqual([refTableId]);

    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "新文章标题Beta" })).toHaveLength(1);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "Alpha" })).toEqual([]);
  });

  it("幽灵行占满单页候选时翻页补采有效命中，且失主表在下一次对账时自动清除", async () => {
    const cols = [{ id: "title", title: "标题", type: "text", isPrimary: true }];
    const ghostRows = Array.from({ length: 50 }, (_, i) => ({
      id: `g-${i}`,
      title: `星云信号 幽灵${i}`,
    }));
    const embeddedTableId = insertTable(cols, ghostRows);
    const hostContentId = insertContent(
      JSON.stringify([
        {
          type: "database",
          id: "n-ghost",
          tableId: embeddedTableId,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    const hostArticleId = insertArticle("即将软删的宿主文章", hostContentId);

    const aliveTableId = insertTable(cols, [{ id: "alive-1", title: "星云信号 有效记录" }]);
    const aliveDbId = insertDatabaseItem("正常库", aliveTableId);

    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);

    // 宿主文章在索引尚未刷新前被软删，索引内仍留有 50 条高排名幽灵行
    mainDb.prepare(`UPDATE articles SET is_delete = 1 WHERE id = ?`).run(hostArticleId);
    const hits = searchDataTableRows(mainDb, indexDb, { keyword: "星云信号", limit: 10 });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      tableId: aliveTableId,
      rowId: "alive-1",
      owner: { kind: "database", databaseItemId: aliveDbId },
    });

    // 再次对账后无有效宿主的内嵌表直接被移出索引
    expect(diffDataTableFtsSources(mainDb, indexDb)).toEqual([embeddedTableId]);
    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    const remaining = indexDb
      .prepare(`SELECT COUNT(*) AS n FROM data_table_rows_fts WHERE table_id = ?`)
      .get(embeddedTableId) as { n: number };
    expect(remaining.n).toBe(0);
  });

  it("统一归属口径：多项目表格活跃项不被归档项否决、空项目内嵌宿主被过滤、跳过超10个软删宿主找到第11个存活宿主", async () => {
    const insertProject = (title: string, archived: number) =>
      Number(
        mainDb
          .prepare(
            `INSERT INTO project (create_time, update_time, title, "desc", children, archived, pinned)
             VALUES (?, ?, ?, '', '[]', ?, 0)`
          )
          .run(clock, clock++, title, archived).lastInsertRowid
      );
    const insertProjectItem = (
      title: string,
      projects: number[],
      opts: { contentId?: number; itemType?: string; refType?: string; refId?: number }
    ) =>
      Number(
        mainDb
          .prepare(
            `INSERT INTO project_item
               (create_time, update_time, title, content_id, children, parents, projects, ref_type, ref_id, project_item_type)
             VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?)`
          )
          .run(
            clock,
            clock++,
            title,
            opts.contentId ?? 0,
            JSON.stringify(projects),
            opts.refType ?? "",
            opts.refId ?? 0,
            opts.itemType ?? "document"
          ).lastInsertRowid
      );

    const archivedProj = insertProject("归档项目", 1);
    const activeProj = insertProject("活跃项目", 0);
    const cols = [{ id: "title", title: "名称", type: "text", isPrimary: true }];

    // 1. 同表对应两个 project_item：一个仅归档、一个活跃 -> 仍可入库与打开活跃项目
    const sharedProjTable = insertTable(cols, [{ id: "sp-1", title: "跨项目共享表记录" }]);
    insertProjectItem("归档副本", [archivedProj], {
      itemType: "table-view",
      refType: "data-table",
      refId: sharedProjTable,
    });
    const activeItemId = insertProjectItem("活跃副本", [activeProj], {
      itemType: "table-view",
      refType: "data-table",
      refId: sharedProjTable,
    });

    // 2. 内嵌于 projects=[] 的 project_item -> openEntity 不可打开，不得入库
    const orphanEmbedTable = insertTable(cols, [{ id: "oe-1", title: "孤立专属词条Orphan" }]);
    const orphanDocContent = insertContent(
      JSON.stringify([
        {
          type: "database",
          id: "n-orphan",
          tableId: orphanEmbedTable,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    insertProjectItem("孤立项目文档", [], { contentId: orphanDocContent });

    // 3. 10 个较新的软删文章宿主 + 第 11 个存活文章宿主 -> 必须越过前 10 个找到存活宿主
    const deepEmbedTable = insertTable(cols, [{ id: "de-1", title: "第十一宿主记录" }]);
    const embedNodeJson = JSON.stringify([
      {
        type: "database",
        id: "n-deep",
        tableId: deepEmbedTable,
        children: [{ type: "formatted", text: "" }],
      },
    ]);
    const aliveContentId = insertContent(embedNodeJson);
    const aliveArtId = insertArticle("存活的第十一宿主", aliveContentId);
    for (let i = 0; i < 10; i++) {
      const deadContentId = insertContent(embedNodeJson);
      const deadArtId = insertArticle(`已删宿主${i}`, deadContentId);
      mainDb.prepare(`UPDATE articles SET is_delete = 1 WHERE id = ?`).run(deadArtId);
    }

    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);

    const sharedHits = searchDataTableRows(mainDb, indexDb, { keyword: "跨项目共享表记录" });
    expect(sharedHits).toHaveLength(1);
    expect(sharedHits[0].owner).toEqual({
      kind: "project-table",
      projectId: activeProj,
      itemId: activeItemId,
    });

    expect(searchDataTableRows(mainDb, indexDb, { keyword: "孤立专属词条Orphan" })).toEqual([]);

    const deepHits = searchDataTableRows(mainDb, indexDb, { keyword: "第十一宿主记录" });
    expect(deepHits).toHaveLength(1);
    expect(deepHits[0].owner).toEqual({
      kind: "entity",
      ref: { kind: "article", id: aliveArtId },
    });
  });

  it("单字中文在索引前后召回一致，且部分对账期间不漏搜尚未入库的表", async () => {
    const cols = [{ id: "title", title: "主题", type: "text", isPrimary: true }];
    const tableA = insertTable(cols, [{ id: "a1", title: "数据库" }]);
    insertDatabaseItem("库A", tableA);
    const tableB = insertTable(cols, [{ id: "b1", title: "未建索引独有词条" }]);
    insertDatabaseItem("库B", tableB);

    // 索引前：单字「数」「库」均可命中
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "数" }).map(r => r.rowId)).toEqual([
      "a1",
    ]);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "库" }).map(r => r.rowId)).toEqual([
      "a1",
    ]);

    // 仅单表入库（部分建成，尚未标记 ready）：表 B 仍必须可被搜到
    reindexDataTableRowsFts(mainDb, indexDb, [tableA]);
    expect(
      searchDataTableRows(mainDb, indexDb, { keyword: "未建索引独有词条" }).map(r => r.rowId)
    ).toEqual(["b1"]);

    // 全量对账完成后：单字「数」「库」依然能稳定命中
    await reconcileDataTableRowsFts(mainDb, indexDb, () => false);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "数" }).map(r => r.rowId)).toEqual([
      "a1",
    ]);
    expect(searchDataTableRows(mainDb, indexDb, { keyword: "库" }).map(r => r.rowId)).toEqual([
      "a1",
    ]);
  });

  it("大表异步对账在行批次间让出事件循环并响应中途取消", async () => {
    const cols = [{ id: "title", title: "标题", type: "text", isPrimary: true }];
    const rows = Array.from({ length: 450 }, (_, i) => ({ id: `r-${i}`, title: `大表记录${i}` }));
    const bigTableId = insertTable(cols, rows);
    insertDatabaseItem("大表", bigTableId);

    let aborted = false;
    let timerRan = false;
    setTimeout(() => {
      timerRan = true;
      aborted = true;
    }, 0);

    const res = await reconcileDataTableRowsFts(mainDb, indexDb, () => aborted);
    expect(timerRan).toBe(true);
    expect(res.aborted).toBe(true);
    const state = indexDb
      .prepare(`SELECT value FROM index_meta WHERE key = 'data_table_fts_state'`)
      .get() as { value?: string } | undefined;
    expect(state).toBeUndefined();
  });
});
