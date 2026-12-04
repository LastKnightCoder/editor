import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INLINE_CONTENT_STORAGE_VERSION } from "@tau/db-schema";
import { getEntityContext } from "../context-query";
import {
  diffDataTableSources,
  reconcileDataTableRefs,
  reindexDataTables,
} from "../data-table-indexer";
import { ContentIdentityTable } from "../../tables/content-identity";
import EntitySearchTable from "../../tables/entity-search";

const SCHEMA_DIR = resolve(__dirname, "../../../../../../../packages/db-schema/schema");
const MAIN_SQL = readFileSync(resolve(SCHEMA_DIR, "main.sql"), "utf8");
const INDEX_SQL = readFileSync(resolve(SCHEMA_DIR, "index.sql"), "utf8");

let mainDb: Database.Database;
let indexDb: Database.Database;
let clock = 2_000;

const insertContent = (text: string, rawJson?: string) => {
  const id = Number(
    mainDb
      .prepare(
        `INSERT INTO contents (create_time, update_time, content, count, ref_count) VALUES (?, ?, ?, ?, 1)`
      )
      .run(
        clock,
        clock++,
        rawJson ?? JSON.stringify([{ type: "paragraph", children: [{ type: "formatted", text }] }]),
        text.length
      ).lastInsertRowid
  );
  return id;
};

const insertCard = (text: string) => {
  const contentId = insertContent(text);
  const id = Number(
    mainDb
      .prepare(
        `INSERT INTO cards (create_time, update_time, content_id, tags, is_top) VALUES (?, ?, ?, '[]', 0)`
      )
      .run(clock, clock++, contentId).lastInsertRowid
  );
  return { id, contentId };
};

const insertArticle = (title: string, contentId = insertContent(title), isDelete = 0) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO articles (create_time, update_time, title, author, content_id, tags, links, banner_bg, is_top, is_delete)
         VALUES (?, ?, ?, '', ?, '[]', '[]', '', 0, ?)`
      )
      .run(clock, clock++, title, contentId, isDelete).lastInsertRowid
  );

const insertTable = (columns: unknown[], rows: unknown[], refCount = 1) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO data_tables (create_time, update_time, columns, rows, ref_count) VALUES (?, ?, ?, ?, ?)`
      )
      .run(clock, clock++, JSON.stringify(columns), JSON.stringify(rows), refCount).lastInsertRowid
  );

const insertDatabaseItem = (title: string, tableId: number) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO database_item (create_time, update_time, title, "desc", archived, pinned, data_table_id)
         VALUES (?, ?, ?, '', 0, 0, ?)`
      )
      .run(clock, clock++, title, tableId).lastInsertRowid
  );

const refsOf = (tableId: number) =>
  indexDb
    .prepare(
      `SELECT row_id, column_id, dst_kind, dst_id FROM data_table_entity_refs
       WHERE table_id = ? ORDER BY row_id, column_id, dst_kind, dst_id`
    )
    .all(tableId);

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

describe("数据表实体引用索引与脉络反查", () => {
  it("对账解析 content-link 列，跳过已回收表，只改行名时通过 displayChanged 触发脉络刷新", async () => {
    const columns = [
      { id: "title", title: "书名", type: "text", isPrimary: true },
      { id: "notes", title: "相关笔记", type: "content-link" },
    ];
    const tableId = insertTable(columns, [
      {
        id: "r1",
        title: "深度工作",
        notes: [
          { kind: "card", id: 10, title: "卡片A" },
          { kind: "article", id: 20, title: "文章B" },
          { kind: "card", id: 10, title: "重复项应去重" },
        ],
      },
    ]);
    const deadTableId = insertTable(
      columns,
      [{ id: "r2", title: "已删表", notes: [{ kind: "card", id: 99 }] }],
      0
    );

    expect(await reconcileDataTableRefs(mainDb, indexDb, () => false)).toEqual({
      processed: 1,
      changed: 1,
      displayChanged: 0,
      aborted: false,
    });
    expect(refsOf(tableId)).toEqual([
      { row_id: "r1", column_id: "notes", dst_kind: "article", dst_id: 20 },
      { row_id: "r1", column_id: "notes", dst_kind: "card", dst_id: 10 },
    ]);
    expect(refsOf(deadTableId)).toEqual([]);
    expect(diffDataTableSources(mainDb, indexDb)).toEqual([]);

    // 仅修改行标题，不改引用集合 -> changed 为 0，displayChanged 为 1（确保脉络展示刷新）
    mainDb.prepare(`UPDATE data_tables SET rows = ?, update_time = ? WHERE id = ?`).run(
      JSON.stringify([
        {
          id: "r1",
          title: "深度工作（修订）",
          notes: [
            { kind: "article", id: 20 },
            { kind: "card", id: 10 },
          ],
        },
      ]),
      clock++,
      tableId
    );
    expect(reindexDataTables(mainDb, indexDb, [tableId])).toEqual({
      processed: 1,
      changed: 0,
      displayChanged: 1,
    });

    // 表进入待回收（ref_count = 0）后对账清理索引
    mainDb
      .prepare(`UPDATE data_tables SET ref_count = 0, update_time = ? WHERE id = ?`)
      .run(clock++, tableId);
    expect(await reconcileDataTableRefs(mainDb, indexDb, () => false)).toEqual({
      processed: 1,
      changed: 1,
      displayChanged: 0,
      aborted: false,
    });
    expect(refsOf(tableId)).toEqual([]);
  });

  it("在文章与共用正文卡片的脉络「被使用」分区反查独立数据库与项目表格", async () => {
    const card = insertCard("注意力残余效应");
    const sharedArticleId = insertArticle("深度工作 · 读后感", card.contentId);

    const columns = [
      { id: "title", title: "书名", type: "text", isPrimary: true },
      { id: "notes", title: "相关笔记", type: "content-link" },
    ];
    const dbTableId = insertTable(columns, [
      { id: "row-deep", title: "深度工作", notes: [{ kind: "card", id: card.id }] },
    ]);
    const dbItemId = insertDatabaseItem("书单", dbTableId);

    const projId = Number(
      mainDb
        .prepare(
          `INSERT INTO project (create_time, update_time, title, "desc", children, archived, pinned)
           VALUES (?, ?, '效率体系', '[]', '[]', 0, 0)`
        )
        .run(clock, clock++).lastInsertRowid
    );
    const projTableId = insertTable(columns, [
      { id: "row-p1", title: "阶段调研", notes: [{ kind: "article", id: sharedArticleId }] },
    ]);
    const projItemId = Number(
      mainDb
        .prepare(
          `INSERT INTO project_item (create_time, update_time, title, content_id, children, parents, projects, ref_type, ref_id, project_item_type, tags)
           VALUES (?, ?, '研究进度表', 0, '[]', '[]', ?, 'data-table', ?, 'table-view', '[]')`
        )
        .run(clock, clock++, JSON.stringify([projId]), projTableId).lastInsertRowid
    );

    await reconcileDataTableRefs(mainDb, indexDb, () => false);

    const ctx = getEntityContext(mainDb, indexDb, { kind: "article", id: sharedArticleId });
    expect(ctx?.usages).toEqual(
      expect.arrayContaining([
        {
          kind: "database",
          key: `database:${dbTableId}:row-deep:notes`,
          title: "深度工作",
          meta: "书单 · 相关笔记",
          open: { page: "database-detail", id: dbItemId, tableId: dbTableId, rowId: "row-deep" },
        },
        {
          kind: "database",
          key: `database:${projTableId}:row-p1:notes`,
          title: "阶段调研",
          meta: "研究进度表 · 相关笔记",
          open: {
            page: "project-detail",
            id: projId,
            itemId: projItemId,
            tableId: projTableId,
            rowId: "row-p1",
          },
        },
      ])
    );
  });

  it("精确通过 content_entity_relations 定位现代 entityRef 内嵌表，且历史 tableId 不发生子串误匹配", async () => {
    const targetCard = insertCard("被内嵌表引用的卡片");
    const columns = [
      { id: "title", title: "主题", type: "text", isPrimary: true },
      { id: "notes", title: "关联", type: "content-link" },
    ];

    // 1. 现代 entityRef 格式：正文里没有数值 tableId，靠 content_entity_relations + content_documents 定位
    ContentIdentityTable.establishBaseline(mainDb);
    const modernTableId = insertTable(columns, [
      { id: "m1", title: "现代内嵌记录", notes: [{ kind: "card", id: targetCard.id }] },
    ]);
    const modernRef = ContentIdentityTable.reference(mainDb, "data-table", modernTableId);
    const hostContentId = insertContent(
      "宿主正文",
      JSON.stringify([
        {
          type: "database",
          id: "node-modern",
          entityRef: modernRef,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    const hostArticleId = insertArticle("现代内嵌宿主文章", hostContentId);
    const docId = "doc-modern-1";
    mainDb
      .prepare(
        `INSERT INTO content_documents (content_id, document_id, format_version, contract_ids, revision)
         VALUES (?, ?, ?, '[]', 'rev-1')`
      )
      .run(hostContentId, docId, INLINE_CONTENT_STORAGE_VERSION);
    mainDb
      .prepare(
        `INSERT INTO content_entity_relations (document_id, node_id, slot, source_id, entity_kind, entity_id)
         VALUES (?, 'node-modern', 'database', ?, 'data-table', ?)`
      )
      .run(docId, modernRef.sourceId, modernRef.entityId);

    // 2. 历史 tableId 格式：确保 tableId=legacy1 不会误命中 tableId=legacy10 的文档
    const legacy1 = insertTable(columns, [
      { id: "l1", title: "一号历史内嵌记录", notes: [{ kind: "card", id: targetCard.id }] },
    ]);
    let legacy10 = legacy1;
    while (legacy10 < legacy1 * 10) legacy10 = insertTable(columns, []);
    const decoyContentId = insertContent(
      "干扰文章",
      JSON.stringify([
        {
          type: "database",
          id: "n10",
          tableId: legacy10,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    insertArticle("十号表干扰文章", decoyContentId);
    const realLegacyContentId = insertContent(
      "真一号宿主",
      JSON.stringify([
        {
          type: "database",
          id: "n1",
          tableId: legacy1,
          children: [{ type: "formatted", text: "" }],
        },
      ])
    );
    const realLegacyArticleId = insertArticle("一号表真正宿主", realLegacyContentId);

    await reconcileDataTableRefs(mainDb, indexDb, () => false);
    const ctx = getEntityContext(mainDb, indexDb, { kind: "card", id: targetCard.id });
    expect(ctx?.usages).toEqual(
      expect.arrayContaining([
        {
          kind: "database",
          key: `database:${modernTableId}:m1:notes`,
          title: "现代内嵌记录",
          meta: "现代内嵌宿主文章 · 关联",
          open: { page: "entity", ref: { kind: "article", id: hostArticleId } },
        },
        {
          kind: "database",
          key: `database:${legacy1}:l1:notes`,
          title: "一号历史内嵌记录",
          meta: "一号表真正宿主 · 关联",
          open: { page: "entity", ref: { kind: "article", id: realLegacyArticleId } },
        },
      ])
    );
  });

  it("entity:resolve-batch 解析多类实体且不因超过 1000 项而截断尾部引用", () => {
    const card = insertCard("时间块方法论");
    const liveArticleId = insertArticle("深度工作书评");
    const deletedArticleId = insertArticle("已删草稿", insertContent("草稿"), 1);

    // 构造 1050 个唯一引用（含尾部真实存活实体），验证不会在第 1000 项截断
    const refs: Array<{ kind: "card" | "article" | "white_board"; id: number }> = [];
    for (let i = 1; i <= 1047; i++) {
      refs.push({ kind: "white_board", id: 50_000 + i });
    }
    refs.push(
      { kind: "card", id: card.id },
      { kind: "article", id: liveArticleId },
      { kind: "article", id: deletedArticleId }
    );

    const resolved = EntitySearchTable.resolveBatch(mainDb, { refs });

    expect(resolved[`card:${card.id}`]).toMatchObject({
      kind: "card",
      id: card.id,
      title: "时间块方法论",
      missing: false,
    });
    expect(resolved[`article:${liveArticleId}`]).toMatchObject({
      kind: "article",
      id: liveArticleId,
      title: "深度工作书评",
      missing: false,
    });
    expect(resolved[`article:${deletedArticleId}`]?.missing).toBe(true);
    expect(resolved["white_board:50001"]?.missing).toBe(true);
  });
});
