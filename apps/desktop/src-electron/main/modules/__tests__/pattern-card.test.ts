import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import type { EntityRef } from "@/entity/ref";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import { completeInsightOutput } from "../insight-actions";
import { createPatternCard, discardPatternCard } from "../pattern-card";
import CardTable from "../tables/card";
import EntityLineageTable from "../tables/entity-lineage";
import { emptyResult } from "../tables/knowledge-ai-insights";
import KnowledgeAiInsightsTable from "../tables/knowledge-ai-insights";
import { must } from "../../test-support";

vi.mock("@/utils/markdown.ts", () => ({ getMarkdown: vi.fn(() => "") }));
vi.mock("../tables/fts", () => ({ default: { removeIndexByIdAndType: vi.fn() } }));
vi.mock("../tables/vec-document", () => ({ default: { removeIndexByIdAndType: vi.fn() } }));
vi.mock("../tables/project", () => ({ default: {} }));

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
});
afterEach(() => db.close());

const end = (ref: EntityRef) => ({
  ref,
  contentId: ref.id,
  title: `${ref.kind} ${ref.id}`,
  topic: "前端 › 像素",
  heading: "",
  block: 0,
  excerpt: "",
});

const card = () =>
  CardTable.createCard(db, {
    content: [{ type: "paragraph", children: [{ type: "formatted", text: "已有" }] }] as never,
    count: 2,
    tags: [],
    isTop: false,
  }).id;

function savePattern(ends: EntityRef[], extra: Partial<KnowledgeMark> = {}) {
  const mark: KnowledgeMark = {
    id: "p1",
    kind: "pattern",
    why: "都反复用了物理像素与 CSS 像素相差 dpr 倍",
    text: "用 dpr 桥接物理像素与 CSS 像素",
    ends: ends.map(end),
    status: "open",
    ...extra,
  };
  return KnowledgeAiInsightsTable.save(db, {
    scope: "subtopic",
    parentId: null,
    projectId: null,
    label: "像素",
    members: [],
    overview: { overview: "", shift: "" },
    result: { ...emptyResult(), marks: [mark] },
    increments: 0,
    model: "m",
  }).id;
}

/** 与卡片显式连接的对方正文集合（content_links 无向边） */
const contentOfCard = (id: number) => CardTable.getCardById(db, id)?.contentId ?? null;

const linkedContentsOf = (id: number) => {
  const contentId = CardTable.getCardById(db, id)?.contentId;
  if (contentId == null) return null;
  return new Set(
    (
      db
        .prepare(
          `SELECT target_content_id AS other FROM content_links WHERE content_id = ?
           UNION SELECT content_id FROM content_links WHERE target_content_id = ?`
        )
        .all(contentId, contentId) as Array<{ other: number }>
    ).map(row => row.other)
  );
};
const statusOf = (nodeId: number) =>
  must(KnowledgeAiInsightsTable.get(db, nodeId), "KnowledgeAiInsightsTable.get(db, nodeId)").result
    .marks[0].status;
const card$ = (id: number) => ({ kind: "card", id }) as const;

describe("同一思路写成卡片", () => {
  it("新建空卡片建立材料关系，保留待处理且重复请求复用草稿", () => {
    const a = card();
    const b = card();
    const nodeId = savePattern([card$(a), card$(b), { kind: "article", id: 7 }]);

    const { card: created, linked } = createPatternCard(db, nodeId, "p1");
    expect(created.content).toEqual([
      { type: "paragraph", children: [{ type: "formatted", text: "" }] },
    ]);
    expect(linked).toBe(true);
    expect(linkedContentsOf(a)).toEqual(new Set([created.contentId]));
    expect(linkedContentsOf(b)).toEqual(new Set([created.contentId]));
    expect(linkedContentsOf(created.id)).toEqual(
      new Set([contentOfCard(a), contentOfCard(b)].filter((v): v is number => v != null))
    );
    expect(EntityLineageTable.sourcesOf(db, [card$(created.id)])).toMatchObject([
      { node: { kind: "article", id: 7 }, relation: "distilled_from" },
    ]);
    expect(statusOf(nodeId)).toBe("open");
    expect(createPatternCard(db, nodeId, "p1").card.id).toBe(created.id);
  });

  it("连接类与矛盾不建卡片", () => {
    for (const kind of ["dup", "conflict"] as const) {
      const nodeId = savePattern([card$(card())], { kind });
      expect(() => createPatternCard(db, nodeId, "p1")).toThrow();
    }
    expect(CardTable.getAllCards(db)).toHaveLength(2);
  });

  it("缺一环连上两端；问了没写不涉及笔记，只建卡片", () => {
    const a = card();
    const chain = savePattern([card$(a), { kind: "article", id: 7 }], { kind: "chain" });
    const linked = createPatternCard(db, chain, "p1");
    expect(linked.linked).toBe(true);
    const asked = savePattern([], { kind: "asked", text: "组播地址怎么分配" });
    const alone = createPatternCard(db, asked, "p1");
    expect(alone.linked).toBe(false);
    expect(KnowledgeAiInsightsTable.get(db, asked)?.result.marks[0].status).toBe("open");
  });

  it("撤回空卡片后保留正文与连接，移除卡片和谱系并重开标记", () => {
    const a = card();
    const nodeId = savePattern([card$(a), { kind: "project-item", id: 3 }]);
    const { card: created } = createPatternCard(db, nodeId, "p1");

    const result = discardPatternCard(db, nodeId, "p1", created.id);
    expect(result?.card.id).toBe(created.id);
    expect(CardTable.getCardById(db, created.id)).toBeFalsy();
    expect(linkedContentsOf(a)).toEqual(new Set([created.contentId]));
    expect(EntityLineageTable.derivedOf(db, [{ kind: "project-item", id: 3 }])).toEqual([]);
    expect(statusOf(nodeId)).toBe("open");
  });

  it("撤回时标记写入失败会回滚卡片、正文和关系，重试后完整撤回", () => {
    const peer = card();
    const source = { kind: "project-item", id: 3 } as const;
    const nodeId = savePattern([card$(peer), source]);
    const { card: created } = createPatternCard(db, nodeId, "p1");
    const readBody = db.prepare("SELECT * FROM contents WHERE id = ?");
    const readOperations = db.prepare("SELECT * FROM operation ORDER BY id");
    const snapshot = () => ({
      card: CardTable.getCardById(db, created.id),
      body: readBody.get(created.contentId),
      connections: linkedContentsOf(peer),
      lineage: EntityLineageTable.derivedOf(db, [source]),
      status: statusOf(nodeId),
      operations: readOperations.all(),
    });
    const before = snapshot();
    expect(before.body).toMatchObject({ ref_count: 1 });
    expect(before.connections).toEqual(new Set([created.contentId]));
    expect(before.lineage).toHaveLength(1);
    expect(before.status).toBe("open");

    db.exec(`CREATE TEMP TRIGGER reject_pattern_reopen BEFORE UPDATE OF result ON knowledge_ai_insights
      WHEN NEW.id = ${nodeId} AND json_extract(NEW.result, '$.marks[0].status') = 'open'
        AND NOT EXISTS (SELECT 1 FROM cards WHERE id = ${created.id})
        AND EXISTS (SELECT 1 FROM contents WHERE id = ${created.contentId} AND ref_count = 0)
      BEGIN SELECT RAISE(ABORT, '基准注入：恢复模式卡片标记失败'); END`);
    const discard = () => discardPatternCard(db, nodeId, "p1", created.id);
    expect(discard).toThrow("基准注入：恢复模式卡片标记失败");
    expect(snapshot()).toEqual(before);

    db.exec("DROP TRIGGER reject_pattern_reopen");
    expect(discard()?.card.id).toBe(created.id);
    expect(snapshot()).toMatchObject({
      card: null,
      body: { ref_count: 0 },
      connections: new Set([created.contentId]),
      lineage: [],
      status: "open",
    });
  });

  it("已经写了内容的卡片不撤回", () => {
    const a = card();
    const nodeId = savePattern([card$(a)]);
    const { card: created } = createPatternCard(db, nodeId, "p1");
    db.prepare(`UPDATE contents SET content = ? WHERE id = ?`).run(
      JSON.stringify([{ type: "paragraph", children: [{ type: "formatted", text: "我的话" }] }]),
      created.contentId
    );

    expect(completeInsightOutput(db, created.contentId)).toBe(true);
    expect(discardPatternCard(db, nodeId, "p1", created.id)).toBeNull();
    expect(CardTable.getCardById(db, created.id)).toBeTruthy();
    expect(linkedContentsOf(a)).toEqual(new Set([created.contentId]));
    expect(statusOf(nodeId)).toBe("linked");
  });
});
