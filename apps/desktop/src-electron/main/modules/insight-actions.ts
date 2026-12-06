import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { isContentEmpty } from "@tau/db-schema/content-metrics";
import type { InsightMark, InsightStatus } from "@/types/content-insights";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import {
  contentMarkKey,
  knowledgeMarkKey,
  type InsightActionData,
  type InsightActionInputs,
  type InsightActionRequest,
  type InsightActionResults,
  type InsightIdentity,
} from "@/types/insight-actions";
import ArticleTable from "./tables/article";
import { isBlankCardContent } from "@/utils/card";
import EntityLineageTable from "./tables/entity-lineage";
import CardTable from "./tables/card";
import ComposeBoardTable from "./tables/compose-board";
import ContentAiInsightsTable from "./tables/content-ai-insights";
import ContentLinkTable from "./tables/content-link";
import KnowledgeAiInsightsTable from "./tables/knowledge-ai-insights";
import TodoGroupTable from "./tables/todo-group";
import TodoItemTable from "./tables/todo-item";
import TodoNoteLinkTable from "./tables/todo-note-link";

function assertActionRequest(value: unknown): asserts value is InsightActionRequest {
  const invalid = () => {
    throw new Error("INVALID_INSIGHT_ACTION");
  };
  if (!value || typeof value !== "object") return invalid();
  const raw = value as Record<string, unknown>;
  if (!raw.input || typeof raw.input !== "object") return invalid();
  const input = raw.input as Record<string, unknown>;
  const id = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
  switch (raw.kind) {
    case "defer":
    case "undoDefer": {
      const identity = input.identity as Record<string, unknown> | undefined;
      if (
        !identity ||
        !["knowledge", "content"].includes(String(identity.source)) ||
        !id(identity.id) ||
        !text(identity.key, 4000)
      )
        return invalid();
      if (raw.kind === "defer") {
        if (
          !text(input.title, 500) ||
          !String(input.title).trim() ||
          (input.description !== undefined && !text(input.description, 20000))
        )
          return invalid();
        if (
          input.notes !== undefined &&
          (!Array.isArray(input.notes) ||
            input.notes.length > 100 ||
            !input.notes.every(
              note =>
                note &&
                typeof note === "object" &&
                id(note.contentId) &&
                (note.title === undefined || text(note.title, 1000)) &&
                (note.type === undefined || text(note.type, 100))
            ))
        )
          return invalid();
      } else if (
        !id(input.todoId) ||
        !["open", "linked", "deferred", "dismissed"].includes(String(input.previousStatus))
      )
        return invalid();
      break;
    }
    case "compose": {
      const article = input.article as Record<string, unknown> | undefined;
      if (
        !id(input.nodeId) ||
        !text(input.key, 4000) ||
        !text(input.intent, 20000) ||
        !text(input.groupName, 200) ||
        (input.fromCardId !== undefined && !id(input.fromCardId)) ||
        !article ||
        !Array.isArray(article.content) ||
        !text(article.title, 1000) ||
        !Array.isArray(article.tags) ||
        !article.tags.every(tag => text(tag, 1000)) ||
        typeof article.bannerBg !== "string" ||
        typeof article.isTop !== "boolean" ||
        typeof article.isDelete !== "boolean"
      )
        return invalid();
      break;
    }
    case "seedApplied":
      if (!text(input.seedId, 128) || !id(input.contentId)) return invalid();
      break;
    case "composition":
    case "complete":
      if (!id(input.contentId)) return invalid();
      break;
    default:
      return invalid();
  }
}

function storedMark(db: Database.Database, identity: InsightIdentity): KnowledgeMark | InsightMark {
  const mark =
    identity.source === "knowledge"
      ? KnowledgeAiInsightsTable.get(db, identity.id)?.result.marks.find(
          mark => knowledgeMarkKey(mark) === identity.key
        )
      : ContentAiInsightsTable.get(db, identity.id)?.result.marks.find(
          mark => contentMarkKey(mark) === identity.key
        );
  if (!mark) throw new Error("INSIGHT_GONE");
  return mark;
}

export function updateInsightAction(
  db: Database.Database,
  identity: InsightIdentity,
  patch: InsightActionData,
  status?: InsightStatus
): void {
  const table = identity.source === "knowledge" ? "knowledge_ai_insights" : "content_ai_insights";
  const column = identity.source === "knowledge" ? "id" : "content_id";
  const mark = storedMark(db, identity);
  if (status) {
    if (identity.source === "knowledge")
      KnowledgeAiInsightsTable.setStatus(db, identity.id, mark.id, status);
    else ContentAiInsightsTable.setStatus(db, identity.id, mark.id, status);
  }
  const row = db.prepare(`SELECT result FROM ${table} WHERE ${column} = ?`).get(identity.id) as {
    result: string;
  };
  const result = JSON.parse(row.result) as { marks: Array<KnowledgeMark | InsightMark> };
  result.marks = result.marks.map(item => (item.id === mark.id ? { ...item, ...patch } : item));
  db.prepare(`UPDATE ${table} SET result = ? WHERE ${column} = ?`).run(
    JSON.stringify(result),
    identity.id
  );
}

function compositionOwner(db: Database.Database, contentId: number) {
  const match = db
    .prepare(`SELECT i.id FROM knowledge_ai_insights i, json_each(i.result, '$.marks') m
    WHERE json_extract(m.value, '$.composition.contentId') = ? LIMIT 1`)
    .get(contentId) as { id: number } | undefined;
  if (match) {
    const mark = KnowledgeAiInsightsTable.get(db, match.id)?.result.marks.find(
      mark => mark.composition?.contentId === contentId
    );
    if (mark?.composition)
      return {
        identity: { source: "knowledge", id: match.id, key: knowledgeMarkKey(mark) } as const,
        mark,
        composition: mark.composition,
      };
  }
  return null;
}

export function completeInsightOutput(db: Database.Database, contentId: number): boolean {
  return db.transaction(() => {
    const draft = db
      .prepare(`SELECT i.id, c.id AS cardId FROM knowledge_ai_insights i, json_each(i.result, '$.marks') m
      JOIN cards c ON c.id = json_extract(m.value, '$.draftCardId') WHERE c.content_id = ? LIMIT 1`)
      .get(contentId) as { id: number; cardId: number } | undefined;
    if (draft) {
      const mark = KnowledgeAiInsightsTable.get(db, draft.id)?.result.marks.find(
        mark => mark.draftCardId === draft.cardId
      );
      const card = CardTable.getCardById(db, draft.cardId);
      if (mark && card && !isContentEmpty(card.content)) {
        updateInsightAction(
          db,
          { source: "knowledge", id: draft.id, key: knowledgeMarkKey(mark) },
          {
            output: { ref: { kind: "card", id: card.id }, contentId },
            draftCardId: undefined,
            draftStatus: undefined,
          },
          "linked"
        );
        return true;
      }
    }
    const owner = compositionOwner(db, contentId);
    if (!owner?.composition.pending) return false;
    const row = db.prepare("SELECT content FROM content_snapshots WHERE id = ?").get(contentId) as
      | { content: string }
      | undefined;
    if (!row) return false;
    const content: unknown = JSON.parse(row.content);
    if (isContentEmpty(content)) return false;
    updateInsightAction(
      db,
      owner.identity,
      {
        composition: { ...owner.composition, pending: false },
        output: { ref: owner.composition.ref, contentId },
      },
      "linked"
    );
    return true;
  })();
}

function defer(
  db: Database.Database,
  input: InsightActionInputs["defer"]
): InsightActionResults["defer"] {
  const mark = storedMark(db, input.identity);
  if (mark.todoId && db.prepare("SELECT 1 FROM todo_item WHERE id = ?").get(mark.todoId)) {
    updateInsightAction(db, input.identity, {}, "deferred");
    return {
      item: TodoItemTable.getItemById(db, mark.todoId),
      created: false,
      previousStatus: mark.status,
    };
  }
  const inbox = TodoGroupTable.getInboxGroup(db);
  if (!inbox || inbox.isArchived) throw new Error("INSIGHT_INBOX_UNAVAILABLE");
  const item = TodoItemTable.createItem(db, {
    groupId: inbox.id,
    title: input.title.trim().slice(0, 120),
    type: "normal",
    description: input.description,
  });
  const seen = new Set<number>();
  for (const note of input.notes ?? []) {
    if (seen.has(note.contentId)) continue;
    seen.add(note.contentId);
    TodoNoteLinkTable.attachExisting(db, { todoId: item.id, ...note });
  }
  updateInsightAction(db, input.identity, { todoId: item.id }, "deferred");
  return { item, created: true, previousStatus: mark.status === "deferred" ? "open" : mark.status };
}

function compose(
  db: Database.Database,
  input: InsightActionInputs["compose"]
): InsightActionResults["compose"] {
  const identity = { source: "knowledge", id: input.nodeId, key: input.key } as const;
  const mark = storedMark(db, identity) as KnowledgeMark;
  if (
    mark.composition &&
    db.prepare("SELECT 1 FROM articles WHERE id = ? AND is_delete = 0").get(mark.composition.ref.id)
  )
    return ArticleTable.getArticleById(db, mark.composition.ref.id);
  if (
    input.fromCardId &&
    mark.draftCardId !== input.fromCardId &&
    !(mark.output?.ref.kind === "card" && mark.output.ref.id === input.fromCardId)
  )
    throw new Error("INSIGHT_DRAFT_CHANGED");
  const article = ArticleTable.createArticle(db, input.article);
  const ref = { kind: "article", id: article.id } as const;
  for (const end of mark.ends) ContentLinkTable.addLink(db, ref, end.ref);
  ComposeBoardTable.ensure(db, article.contentId, input.intent);
  const groups = mark.ends.length
    ? [
        {
          name: input.groupName,
          items: mark.ends.map(end => ({
            ref: end.ref,
            contentId: end.contentId,
            title: end.title,
            heading: end.heading,
            block: end.block,
            why: end.excerpt || mark.why,
          })),
        },
      ]
    : [];
  const composition = {
    ref,
    contentId: article.contentId,
    seedId: randomUUID(),
    groups,
    seedPending: groups.length > 0,
    pending: true,
  };
  updateInsightAction(
    db,
    identity,
    { composition, draftCardId: undefined, draftStatus: undefined },
    mark.draftStatus ?? (mark.status === "linked" ? "open" : mark.status)
  );
  if (input.fromCardId) {
    const card = CardTable.getCardById(db, input.fromCardId);
    if (card && isBlankCardContent(card.content)) {
      EntityLineageTable.removeToDst(db, { kind: "card", id: card.id }, "distilled_from");
      CardTable.deleteCard(db, card.id);
    } else if (card) ContentLinkTable.addLink(db, ref, { kind: "card", id: input.fromCardId });
  }
  completeInsightOutput(db, article.contentId);
  return article;
}

export function performInsightAction(
  db: Database.Database,
  request: InsightActionRequest
): InsightActionResults[keyof InsightActionResults] {
  assertActionRequest(request);
  return db.transaction(() => {
    switch (request.kind) {
      case "defer":
        return defer(db, request.input);
      case "undoDefer": {
        const { identity, todoId, previousStatus } = request.input;
        const mark = storedMark(db, identity);
        if (mark.todoId !== todoId || mark.status !== "deferred") return false;
        TodoItemTable.deleteItemCascade(db, { id: todoId });
        updateInsightAction(db, identity, { todoId: undefined }, previousStatus);
        return true;
      }
      case "compose":
        return compose(db, request.input);
      case "composition":
        return compositionOwner(db, request.input.contentId)?.composition ?? null;
      case "seedApplied": {
        const owner = compositionOwner(db, request.input.contentId);
        if (!owner || owner.composition.seedId !== request.input.seedId) return false;
        updateInsightAction(db, owner.identity, {
          composition: { ...owner.composition, seedPending: false },
        });
        return true;
      }
      case "complete":
        return completeInsightOutput(db, request.input.contentId);
    }
  })();
}
