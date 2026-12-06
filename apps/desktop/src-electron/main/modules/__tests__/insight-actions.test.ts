import { must } from "../../test-support";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Descendant } from "slate";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { DEFAULT_ARTICLE_CONTENT } from "@/constants";
import type { InsightActionRequest, InsightActionResults } from "@/types/insight-actions";
import { knowledgeMarkKey } from "@/types/insight-actions";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import { performInsightAction, completeInsightOutput } from "../insight-actions";
import { createPatternCard, discardPatternCard } from "../pattern-card";
import ContentAiInsightsTable from "../tables/content-ai-insights";
import TodoItemTable from "../tables/todo-item";
import { contentMarkKey } from "@/types/insight-actions";
import TodoGroupTable from "../tables/todo-group";
import CardTable from "../tables/card";
import KnowledgeAiInsightsTable, { emptyResult } from "../tables/knowledge-ai-insights";

vi.mock("@/utils/markdown.ts", () => ({ getMarkdown: vi.fn(() => "") }));
vi.mock("../tables/fts", () => ({ default: { removeIndexByIdAndType: vi.fn() } }));
vi.mock("../tables/vec-document", () => ({ default: { removeIndexByIdAndType: vi.fn() } }));

let db: Database.Database;
let mark: KnowledgeMark;
let nodeId: number;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
  TodoGroupTable.ensureSystemGroups(db);
  const card = CardTable.createCard(db, {
    content: DEFAULT_ARTICLE_CONTENT,
    count: 0,
    tags: [],
    isTop: false,
  });
  mark = {
    id: "m1",
    kind: "pattern",
    text: "一个思路",
    why: "理由",
    status: "open",
    ends: [
      {
        ref: { kind: "card", id: card.id },
        contentId: card.contentId,
        title: "素材",
        topic: "主题",
        heading: "",
        block: 0,
        excerpt: "",
      },
    ],
  };
  nodeId = KnowledgeAiInsightsTable.save(db, {
    scope: "topic",
    parentId: null,
    projectId: null,
    label: "主题",
    members: [],
    overview: { overview: "", shift: "" },
    result: { ...emptyResult(), marks: [mark] },
    increments: 0,
    model: "m",
  }).id;
});
afterEach(() => db.close());
const identity = () => ({ source: "knowledge", id: nodeId, key: knowledgeMarkKey(mark) }) as const;
const current = () =>
  must(must(KnowledgeAiInsightsTable.get(db, nodeId), "洞见记录").result.marks[0], "洞见标记");
const defer = (contentId = mark.ends[0].contentId) =>
  performInsightAction(db, {
    kind: "defer",
    input: { identity: identity(), title: "整理思路", notes: [{ contentId }] },
  }) as InsightActionResults["defer"];
const compose = (fromCardId?: number, content = DEFAULT_ARTICLE_CONTENT) =>
  performInsightAction(db, {
    kind: "compose",
    input: {
      nodeId,
      key: knowledgeMarkKey(mark),
      article: {
        title: "草稿",
        content,
        author: "",
        tags: [],
        links: [],
        bannerBg: "",
        isTop: false,
        isDelete: false,
        count: 0,
      },
      intent: "整理",
      groupName: "素材",
      fromCardId,
    },
  }) as InsightActionResults["compose"];

it("同一洞见重分析后复用待办，撤销只删除这一条且可重复执行", () => {
  const first = defer();
  KnowledgeAiInsightsTable.save(
    db,
    {
      ...must(KnowledgeAiInsightsTable.get(db, nodeId), "洞见记录"),
      result: { ...emptyResult(), marks: [{ ...mark, id: "m9" }] },
    },
    nodeId
  );
  const again = defer();
  expect(again.created).toBe(false);
  expect(again.item.id).toBe(first.item.id);
  expect(current()).toMatchObject({ status: "deferred", todoId: first.item.id });
  const undo: InsightActionRequest = {
    kind: "undoDefer",
    input: { identity: identity(), todoId: first.item.id, previousStatus: first.previousStatus },
  };
  expect(performInsightAction(db, undo)).toBe(true);
  expect(performInsightAction(db, undo)).toBe(false);
  expect(db.prepare("SELECT id FROM todo_item").all()).toEqual([]);
  expect(current().status).toBe("open");
});

it("材料挂载失败时待办创建与洞见状态一起回滚", () => {
  expect(() => defer(999999)).toThrow("CONTENT_NOT_FOUND");
  expect(db.prepare("SELECT id FROM todo_item").all()).toEqual([]);
  expect(current()).toMatchObject({ status: "open" });
  expect(current().todoId).toBeUndefined();
});

it("刷新后仍能恢复素材，重复起草复用同一篇产出文章", () => {
  const article = compose();
  expect(compose().id).toBe(article.id);
  const seed = performInsightAction(db, {
    kind: "composition",
    input: { contentId: article.contentId },
  }) as InsightActionResults["composition"];
  expect(seed?.groups[0].items[0].ref).toEqual(mark.ends[0].ref);
  expect(seed?.seedPending).toBe(true);
  performInsightAction(db, {
    kind: "seedApplied",
    input: { contentId: article.contentId, seedId: must(seed, "待摆素材").seedId },
  });
  expect(current().composition?.seedPending).toBe(false);
});

it("完成写入失败保留待完成关系，重试成功后才确认产出", () => {
  const article = compose();
  expect(completeInsightOutput(db, article.contentId)).toBe(false);
  db.prepare("UPDATE contents SET content = ? WHERE id = ?").run(
    JSON.stringify([{ type: "paragraph", children: [{ type: "formatted", text: "真实正文" }] }]),
    article.contentId
  );
  db.exec(
    "CREATE TEMP TRIGGER reject_completion BEFORE UPDATE ON knowledge_ai_insights BEGIN SELECT RAISE(ABORT, 'write failed'); END"
  );
  expect(() => completeInsightOutput(db, article.contentId)).toThrow("write failed");
  expect(current().composition?.pending).toBe(true);
  db.exec("DROP TRIGGER reject_completion");
  expect(completeInsightOutput(db, article.contentId)).toBe(true);
  expect(current().composition?.pending).toBe(false);
  expect(current().status).toBe("linked");
});

it("空卡交接给文章后，迟到的撤回不会重新打开已完成洞见", () => {
  const draft = createPatternCard(db, nodeId, mark.id).card;
  const article = compose(draft.id);
  db.prepare("UPDATE contents SET content = ? WHERE id = ?").run(
    JSON.stringify([{ type: "paragraph", children: [{ type: "formatted", text: "文章完成" }] }]),
    article.contentId
  );
  completeInsightOutput(db, article.contentId);
  expect(discardPatternCard(db, nodeId, mark.id, draft.id)).toBeNull();
  expect(current().status).toBe("linked");
});

it("暂缓待办已被删除时重新创建，撤销不恢复没有待办的暂缓态", () => {
  const first = defer();
  TodoItemTable.deleteItemCascade(db, { id: first.item.id });
  const next = defer();
  expect(next.item.id).not.toBe(first.item.id);
  expect(next.previousStatus).toBe("open");
  performInsightAction(db, {
    kind: "undoDefer",
    input: { identity: identity(), todoId: next.item.id, previousStatus: next.previousStatus },
  });
  expect(current().status).toBe("open");
});

it("同一正文的不同补写问题各自暂缓，重复加入仍复用各自待办", () => {
  const contentId = mark.ends[0].contentId;
  const first = {
    id: "g1",
    kind: "gap",
    block: 0,
    anchor: "",
    text: "补写原因",
    why: "理由",
    status: "open",
  } as const;
  const second = { ...first, id: "g2", text: "补写边界" };
  ContentAiInsightsTable.save(db, {
    contentId,
    textDigest: "d",
    model: "m",
    result: { lead: "", candidates: 0, asks: [], marks: [first, second] },
  });
  const add = (gap: typeof first | typeof second) =>
    performInsightAction(db, {
      kind: "defer",
      input: {
        identity: { source: "content", id: contentId, key: contentMarkKey(gap) },
        title: gap.text,
      },
    }) as InsightActionResults["defer"];
  const a = add(first),
    b = add(second);
  expect(a.item.id).not.toBe(b.item.id);
  expect(add(first).item.id).toBe(a.item.id);
  expect(add(second).item.id).toBe(b.item.id);
});

it("卡片写入正文并完成后仍可带原文转入文章，旧卡保留且完成归属转移", () => {
  const draft = createPatternCard(db, nodeId, mark.id).card;
  const body: Descendant[] = [
    { type: "paragraph", children: [{ type: "formatted", text: "已写下的思路" }] },
  ];
  db.prepare("UPDATE contents SET content = ? WHERE id = ?").run(
    JSON.stringify(body),
    draft.contentId
  );
  expect(completeInsightOutput(db, draft.contentId)).toBe(true);
  const article = compose(draft.id, body);
  expect(article.content).toEqual(body);
  expect(CardTable.getCardById(db, draft.id)?.content).toEqual(body);
  expect(current().output?.ref).toEqual({ kind: "article", id: article.id });
  expect(current().status).toBe("linked");
});
