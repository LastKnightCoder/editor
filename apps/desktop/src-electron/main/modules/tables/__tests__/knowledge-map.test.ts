/**
 * 知识地图表的 IO：主库与索引库都用真实的 main.sql / index.sql 产物建表，读写一轮验证契约。
 */

import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as sqliteVec from "sqlite-vec";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../video-note-index-queue");
import type { KnowledgeMap } from "@/knowledge-map/types";
import { reindexContents } from "../../entity-context/ref-indexer";
import indexManager from "../../main-content-index-db";
import KnowledgeMapTable, {
  KNOWLEDGE_MAP_COMPUTED_AT_KEY,
  KNOWLEDGE_MAP_FINGERPRINT_KEY,
} from "../knowledge-map";
import { must } from "../../../test-support";

const SCHEMA_DIR = resolve(__dirname, "../../../../../../../packages/db-schema/schema");
const MAIN_SQL = readFileSync(resolve(SCHEMA_DIR, "main.sql"), "utf8");
const INDEX_SQL = readFileSync(resolve(SCHEMA_DIR, "index.sql"), "utf8");

let mainDb: Database.Database;
let indexDb: Database.Database;
let clock = 1_000;

const text = (t: string) => ({ type: "formatted", text: t });
const p = (...children: unknown[]) => ({ type: "paragraph", children });
const link = (contentType: string, refId: number, contentId?: number) => ({
  type: "content-link",
  contentType,
  refId,
  contentId,
  contentTitle: "x",
  children: [text("x")],
});

const content = (nodes: unknown[] = [p(text("正文"))], count = 2, updateTime = clock++) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO contents (create_time, update_time, content, count, ref_count) VALUES (?, ?, ?, ?, 1)`
      )
      .run(updateTime, updateTime, JSON.stringify(nodes), count).lastInsertRowid
  );
const card = (contentId: number, tags: string[] = [], updateTime = clock) =>
  Number(
    mainDb
      .prepare(`INSERT INTO cards (create_time, update_time, tags, content_id) VALUES (?, ?, ?, ?)`)
      .run(updateTime, updateTime, JSON.stringify(tags), contentId).lastInsertRowid
  );
/** 两份正文之间建显式连接（content_links 无向边） */
const linkContents = (a: number, b: number) =>
  mainDb
    .prepare(
      `INSERT INTO content_links (content_id, target_content_id, create_time) VALUES (?, ?, ?)`
    )
    .run(Math.min(a, b), Math.max(a, b), clock++);
const article = (contentId: number, tags: string[] = [], isDelete = 0) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO articles (create_time, update_time, title, author, tags, links, content_id, is_delete)
         VALUES (?, ?, '文', '', ?, '[]', ?, ?)`
      )
      .run(clock, clock, JSON.stringify(tags), contentId, isDelete).lastInsertRowid
  );
const project = (title: string) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO project (create_time, update_time, title, children) VALUES (?, ?, ?, '[]')`
      )
      .run(clock, clock, title).lastInsertRowid
  );
const item = (
  contentId: number,
  options: {
    title?: string;
    projectId?: number;
    projectIds?: number[];
    parent?: number;
    tags?: string[];
    type?: string;
    refType?: string;
  } = {}
) =>
  Number(
    mainDb
      .prepare(
        `INSERT INTO project_item (create_time, update_time, title, content_id, children, parents, projects, project_item_type, ref_type, tags)
         VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`
      )
      .run(
        clock,
        clock,
        options.title ?? "文档",
        contentId,
        JSON.stringify(options.parent ? [options.parent] : []),
        JSON.stringify(options.projectIds ?? (options.projectId ? [options.projectId] : [])),
        options.type ?? "document",
        options.refType ?? null,
        JSON.stringify(options.tags ?? [])
      ).lastInsertRowid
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

const sample: KnowledgeMap = {
  computedAt: 1234,
  nodes: [
    { key: "article:2", x: 10, y: 20, topic: 1, subtopic: -1 },
    { key: "card:1", x: 1.5, y: -2, topic: 0, subtopic: 2 },
  ],
  topics: [
    { id: 0, parent: -1, label: "JavaScript", colorSlot: 3, size: 1 },
    { id: 1, parent: -1, label: "CSS", colorSlot: 5, size: 1 },
    { id: 2, parent: 0, label: "Symbol", colorSlot: 3, size: 1 },
  ],
};
const sortedNodes = (map: KnowledgeMap) => [...map.nodes].sort((a, b) => (a.key < b.key ? -1 : 1));

describe("KnowledgeMapTable：读写", () => {
  it("没算过时 load 返回 null", () => {
    expect(KnowledgeMapTable.load(indexDb)).toBeNull();
  });

  it("save 后 load 原样读回，并记下指纹；save 是整体替换", () => {
    KnowledgeMapTable.save(indexDb, sample, "fp-1");
    const loaded = must(KnowledgeMapTable.load(indexDb), "KnowledgeMapTable.load(indexDb)");
    expect(loaded.computedAt).toBe(1234);
    expect(sortedNodes(loaded)).toEqual(sample.nodes);
    expect(loaded.topics).toEqual(sample.topics);
    expect(KnowledgeMapTable.storedFingerprint(indexDb)).toBe("fp-1");

    KnowledgeMapTable.save(
      indexDb,
      {
        computedAt: 99,
        nodes: [{ key: "card:7", x: 0, y: 0, topic: 0, subtopic: -1 }],
        topics: [sample.topics[0]],
      },
      "fp-2"
    );
    expect(
      must(KnowledgeMapTable.load(indexDb), "KnowledgeMapTable.load(indexDb)").nodes.map(n => n.key)
    ).toEqual(["card:7"]);
  });

  it("upsertNode 新增与覆盖，removeNode 删除", () => {
    KnowledgeMapTable.save(indexDb, sample, "fp");
    KnowledgeMapTable.upsertNode(indexDb, {
      key: "project-item:3",
      x: 5,
      y: 5,
      topic: 0,
      subtopic: -1,
    });
    KnowledgeMapTable.upsertNode(indexDb, { key: "card:1", x: 9, y: 9, topic: 1, subtopic: -1 });
    KnowledgeMapTable.removeNode(indexDb, "article:2");
    const byKey = new Map(
      must(KnowledgeMapTable.load(indexDb), "KnowledgeMapTable.load(indexDb)").nodes.map(n => [
        n.key,
        n,
      ])
    );
    expect([...byKey.keys()].sort()).toEqual(["card:1", "project-item:3"]);
    expect(byKey.get("card:1")).toMatchObject({ x: 9, topic: 1 });
  });

  it("没有向量表时 hasVectors 为 false、neighborsOf 为空，不抛错", () => {
    expect(KnowledgeMapTable.hasVectors(indexDb, "card:1")).toBe(false);
    expect(KnowledgeMapTable.neighborsOf(indexDb, "card:1", 8)).toEqual([]);
  });

  it("readFingerprint 读 embedding 指纹，与地图自己的指纹分开存", () => {
    indexDb
      .prepare("INSERT INTO vec_index_meta (key, value, updated_at) VALUES (?, ?, 0)")
      .run("main_content_embedding_fingerprint", "model-a");
    expect(KnowledgeMapTable.readFingerprint(indexDb)).toBe("model-a");
    expect(KNOWLEDGE_MAP_FINGERPRINT_KEY).not.toBe("main_content_embedding_fingerprint");
  });
});

describe("KnowledgeMapTable.listEntities：节点范围与命名", () => {
  it("卡片、未删文章、有正文的项目文档；共用正文只出一个节点并继承全部项目归属", () => {
    const shared = content();
    const cardId = card(shared, ["JavaScript/Symbol"]);
    const pid = project("前端体系");
    const extraPid = project("B站视频");
    item(shared, { projectId: pid, refType: "card" }); // 与卡片共用正文：并入卡片项目归属
    item(shared, { projectId: extraPid, refType: "content" }); // 历史 ref_type='content' 同正文挂载
    const videoOnlyDocId = item(content(), {
      projectId: extraPid,
      title: "仅挂载项目的视频笔记",
      refType: "content",
    });
    const articleId = article(content(), ["渲染"]);
    article(content(), [], 1); // 软删：不出
    const docId = item(content(), { projectId: pid, title: "浏览器" });
    item(content([], 0), { projectId: pid }); // 空正文：不出
    item(content(), { projectId: pid, type: "white-board" }); // 非文档：不出

    const entities = KnowledgeMapTable.listEntities(mainDb);
    expect(entities.map(e => e.key)).toEqual([
      `article:${articleId}`,
      `card:${cardId}`,
      `project-item:${videoOnlyDocId}`,
      `project-item:${docId}`,
    ]);
    const cardEntity = entities.find(e => e.key === `card:${cardId}`);
    expect(cardEntity?.projectIds).toEqual([pid, extraPid]);

    const items = KnowledgeMapTable.listItems(mainDb, indexDb);
    expect(items.find(e => e.key === `card:${cardId}`)?.projects).toEqual([
      { id: pid, title: "前端体系" },
      { id: extraPid, title: "B站视频" },
    ]);
    expect(items.find(e => e.key === `project-item:${videoOnlyDocId}`)?.projects).toEqual([
      { id: extraPid, title: "B站视频" },
    ]);
  });

  it("无标签卡片共用项目文档正文时，去重后沿用项目路径标签并保留项目树连边", () => {
    const pid = project("B站视频");
    const rootContent = content();
    const rootCardId = card(rootContent, []);
    const rootDocId = item(rootContent, { projectId: pid, title: "总览", refType: "content" });
    const childContent = content();
    const childCardId = card(childContent, []);
    item(childContent, {
      projectId: pid,
      title: "细节",
      parent: rootDocId,
      refType: "content",
    });

    const entities = KnowledgeMapTable.listEntities(mainDb);
    expect(entities.find(e => e.key === `card:${rootCardId}`)?.tags).toEqual(["B站视频/总览"]);
    expect(entities.find(e => e.key === `card:${childCardId}`)?.tags).toEqual(["B站视频/总览"]);

    const { nodes } = KnowledgeMapTable.readInputs(mainDb, indexDb);
    const byKey = new Map(nodes.map(n => [n.key, n]));
    const rootIndex = must(byKey.get(`card:${rootCardId}`), "root card").id;
    expect(must(byKey.get(`card:${childCardId}`), "child card").links).toEqual([rootIndex]);
  });

  it("项目文档有 tag 用 tag，没有则用「项目名 / 顶层文档」", () => {
    const pid = project("前端体系");
    const root = item(content(), { projectId: pid, title: "渲染" });
    const child = item(content(), { projectId: pid, title: "重排", parent: root });
    const grandchild = item(content(), { projectId: pid, title: "细节", parent: child });
    const tagged = item(content(), { projectId: pid, tags: ["自己的标签"] });
    const tags = new Map(KnowledgeMapTable.listEntities(mainDb).map(e => [e.key, e.tags]));
    expect(tags.get(`project-item:${root}`)).toEqual(["前端体系/渲染"]);
    expect(tags.get(`project-item:${child}`)).toEqual(["前端体系/渲染"]);
    expect(tags.get(`project-item:${grandchild}`)).toEqual(["前端体系/渲染"]);
    expect(tags.get(`project-item:${tagged}`)).toEqual(["自己的标签"]);
  });

  it("driftCount 数重算之后增量放置的与编辑过的节点（含只改了正文的），按键去重", () => {
    const computedAt = 10_000;
    KnowledgeMapTable.save(indexDb, { ...sample, computedAt }, "fp");
    card(content(undefined, 2, computedAt - 500), [], computedAt - 500); // 都没动
    card(content(undefined, 2, computedAt + 10), [], computedAt - 500); // 只改了正文
    const fresh = card(content(undefined, 2, computedAt + 20), [], computedAt + 20); // 新建且已放置
    KnowledgeMapTable.upsertNode(indexDb, {
      key: `card:${fresh}`,
      x: 0,
      y: 0,
      topic: 0,
      subtopic: -1,
    });
    const entities = KnowledgeMapTable.listEntities(mainDb);
    expect(KnowledgeMapTable.driftCount(entities, indexDb, computedAt)).toBe(2);
  });
});

describe("KnowledgeMapTable.readInputs", () => {
  it("显式连接与跨类型的内联引用都成为边；下标按键排序，坏 JSON 不抛错", () => {
    const targetContent = content();
    const target = card(targetContent, ["甲"]);
    const other = card(content(), []);
    const linkingContent = content();
    const linking = card(linkingContent, ["乙"]);
    linkContents(linkingContent, targetContent);
    const articleContent = content([p(link("card", target, targetContent))]);
    const articleId = article(articleContent);
    const pid = project("项目");
    const docContent = content([p(link("article", articleId))]);
    const docId = item(docContent, { projectId: pid });
    mainDb.prepare("UPDATE cards SET tags = 'broken' WHERE id = ?").run(other);
    reindexContents(mainDb, indexDb, [articleContent, docContent]);

    const { nodes, chunks } = KnowledgeMapTable.readInputs(mainDb, indexDb);
    const byKey = new Map(nodes.map(n => [n.key, n]));
    const index = (key: string) => must(byKey.get(key), "byKey.get(key)").id;
    expect(nodes.map(n => n.id)).toEqual(nodes.map((_, i) => i));
    expect(must(byKey.get(`card:${linking}`), "byKey.get(`card:${linking}`)").links).toEqual([
      index(`card:${target}`),
    ]);
    expect(
      must(byKey.get(`article:${articleId}`), "byKey.get(`article:${articleId}`)").links
    ).toEqual([index(`card:${target}`)]);
    expect(
      must(byKey.get(`project-item:${docId}`), "byKey.get(`project-item:${docId}`)").links
    ).toEqual([index(`article:${articleId}`)]);
    expect(must(byKey.get(`card:${other}`), "byKey.get(`card:${other}`)").tags).toEqual([]);
    // 没有 vec_documents 表（未配置 embedding）时不抛错、没有向量
    expect(chunks).toEqual([]);
  });

  it("项目文档连到最近的、在地图上的祖先，跨过空文档", () => {
    const pid = project("Docker");
    const root = item(content(), { projectId: pid, title: "Docker" });
    const empty = item(content([], 0), { projectId: pid, title: "空章节", parent: root });
    const leaf = item(content(), { projectId: pid, title: "镜像", parent: empty });
    const child = item(content(), { projectId: pid, title: "容器", parent: root });
    const { nodes } = KnowledgeMapTable.readInputs(mainDb, indexDb);
    const byKey = new Map(nodes.map(n => [n.key, n]));
    const rootIndex = must(
      byKey.get(`project-item:${root}`),
      "byKey.get(`project-item:${root}`)"
    ).id;
    expect(byKey.has(`project-item:${empty}`)).toBe(false);
    expect(
      must(byKey.get(`project-item:${leaf}`), "byKey.get(`project-item:${leaf}`)").links
    ).toEqual([rootIndex]);
    expect(
      must(byKey.get(`project-item:${child}`), "byKey.get(`project-item:${child}`)").links
    ).toEqual([rootIndex]);
    expect(
      must(byKey.get(`project-item:${root}`), "byKey.get(`project-item:${root}`)").links
    ).toEqual([]);
  });
});

describe("initSchema：旧版知识地图表丢弃重建", () => {
  const manager = indexManager as unknown as {
    initSchema(db: Database.Database): void;
    resolveVecDimensionsFromSetting(): number;
  };

  beforeEach(() => {
    sqliteVec.load(indexDb);
    vi.spyOn(manager, "resolveVecDimensionsFromSetting").mockReturnValue(3);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("card_id 结构的表连同 topics、指纹键一起清除，重建为 node_key 结构", () => {
    indexDb.exec(
      `DROP TABLE knowledge_map_nodes;
       CREATE TABLE knowledge_map_nodes (
         card_id INTEGER PRIMARY KEY,
         x REAL NOT NULL,
         y REAL NOT NULL,
         topic INTEGER NOT NULL DEFAULT -1,
         subtopic INTEGER NOT NULL DEFAULT -1,
         update_time INTEGER NOT NULL
       );
       INSERT INTO knowledge_map_nodes (card_id, x, y, update_time) VALUES (1, 0.5, 1, 111);`
    );
    const setMeta = indexDb.prepare(
      "INSERT INTO index_meta (key, value, updated_at) VALUES (?, ?, 0)"
    );
    setMeta.run(KNOWLEDGE_MAP_FINGERPRINT_KEY, "fp-old");
    setMeta.run(KNOWLEDGE_MAP_COMPUTED_AT_KEY, "111");

    manager.initSchema(indexDb);

    const columns = (
      indexDb.pragma("table_info(knowledge_map_nodes)") as Array<{ name: string }>
    ).map(column => column.name);
    expect(columns).toContain("node_key");
    expect(columns).not.toContain("card_id");
    expect(indexDb.prepare("SELECT COUNT(*) AS n FROM knowledge_map_nodes").get()).toEqual({
      n: 0,
    });
    expect(indexDb.prepare("SELECT COUNT(*) AS n FROM knowledge_map_topics").get()).toEqual({
      n: 0,
    });
    expect(
      indexDb
        .prepare("SELECT COUNT(*) AS n FROM index_meta WHERE key IN (?, ?)")
        .get(KNOWLEDGE_MAP_FINGERPRINT_KEY, KNOWLEDGE_MAP_COMPUTED_AT_KEY)
    ).toEqual({ n: 0 });
    KnowledgeMapTable.save(indexDb, sample, "fp-new");
    expect(
      sortedNodes(must(KnowledgeMapTable.load(indexDb), "KnowledgeMapTable.load(indexDb)"))
    ).toEqual(sample.nodes);
  });

  it("已是 node_key 结构的表与指纹不受影响", () => {
    KnowledgeMapTable.save(indexDb, sample, "fp-keep");
    manager.initSchema(indexDb);
    expect(
      sortedNodes(must(KnowledgeMapTable.load(indexDb), "KnowledgeMapTable.load(indexDb)"))
    ).toEqual(sample.nodes);
    expect(KnowledgeMapTable.storedFingerprint(indexDb)).toBe("fp-keep");
  });
});
