// 移动端闪卡 AI 助手三支单一职责工具（与桌面端 flashcard-tools.ts 严格同协议）：
// 1) flashcard_query（只读）：查询卡组、卡片检索、或薄弱点诊断聚合报告
// 2) flashcard_prepare_practice（只读）：校验真实卡片 ID 并输出「开始专项练习」入口卡，零写入
// 3) flashcard_manage（写操作，经统一审批流）：创建/修改/暂停/恢复/删除卡片与卡组

import { cardSuspensionPatch } from "@tau/shared/flashcard-schedule";
import { validateMobileFlashcard } from "../../features/flashcard/validateDraft";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { parseClozeTextSegments } from "@tau/shared/flashcard-cloze";
import type { Descendant } from "slate";
import * as tauri from "../tauri";
import type { AiToolExecutionContext } from "@tau/ai/contracts";
import {
  assertContentWriteContext,
  captureContentWriteContext,
  type ContentWriteContext,
} from "../content-write-context";
import { getQueryClient } from "../../router/query/PageQueryProvider";
import { toast } from "../../components/toast";
import { richTextPlainText } from "../../utils/richTextText";
import { flashcardTranslator } from "../../features/flashcard/i18n";
import type {
  Flashcard,
  FlashcardData,
  FlashcardDifficulty,
  FlashcardOption,
  FlashcardStatus,
  FlashcardType,
} from "../../features/flashcard/types";
import { failure, integer, objectSchema, ok, text, type HostTool } from "./tool";

export const FLASHCARD_PRACTICE_RENDERER_KEY = "flashcard_practice";
export const FLASHCARD_OPERATION_RENDERER_KEY = "flashcard_operation";

const MAX_BATCH_CREATE = 20;
const FLASHCARD_TYPES: readonly FlashcardType[] = [
  "qa",
  "cloze",
  "single-choice",
  "multiple-choice",
  "boolean",
];
const FLASHCARD_DIFFICULTIES: readonly FlashcardDifficulty[] = [
  "foundation",
  "standard",
  "advanced",
];
const FLASHCARD_STATUSES: readonly FlashcardStatus[] = ["new", "learning", "review", "suspended"];

function scopedFlashcardCommands(execution: AiToolExecutionContext) {
  let captured: Promise<ContentWriteContext> | undefined;
  const call = async <T>(operation: (context: ContentWriteContext) => Promise<T>): Promise<T> => {
    execution.signal.throwIfAborted();
    const context = await (captured ??= captureContentWriteContext(execution.session.databaseName));
    execution.signal.throwIfAborted();
    assertContentWriteContext(context);
    const result = await operation(context);
    execution.signal.throwIfAborted();
    assertContentWriteContext(context);
    return result;
  };
  return {
    flashcardListDecks: () => call(context => tauri.flashcardListDecks(context)),
    flashcardListCards: (params: Parameters<typeof tauri.flashcardListCards>[0]) =>
      call(context => tauri.flashcardListCards(params, context)),
    flashcardGetCards: (ids: number[]) => call(context => tauri.flashcardGetCards(ids, context)),
    flashcardGetCard: (id: number) => call(context => tauri.flashcardGetCard(id, context)),
    flashcardDiagnosis: (params: Parameters<typeof tauri.flashcardDiagnosis>[0]) =>
      call(context => tauri.flashcardDiagnosis(params, context)),
    flashcardCreateDeck: (payload: Parameters<typeof tauri.flashcardCreateDeck>[0]) =>
      call(context => tauri.flashcardCreateDeck(payload, context)),
    flashcardCreateCards: (cards: Parameters<typeof tauri.flashcardCreateCards>[0]) =>
      call(context => tauri.flashcardCreateCards(cards, context)),
    flashcardUpdateCard: (id: number, payload: Parameters<typeof tauri.flashcardUpdateCard>[1]) =>
      call(context => tauri.flashcardUpdateCard(id, payload, context)),
    flashcardDeleteCard: (id: number) => call(context => tauri.flashcardDeleteCard(id, context)),
  };
}

function invalidateFlashcards() {
  void getQueryClient()?.invalidateQueries({ queryKey: ["flashcard"] });
}

function notifyToast(message: string) {
  if (typeof document !== "undefined") {
    toast.success(message);
  }
}

function textToPromptNodes(raw: string, cloze = false): Descendant[] {
  return raw.split("\n").map(line => {
    const children: Array<Record<string, unknown>> = [];
    if (cloze) {
      const segments = parseClozeTextSegments(line);
      if (segments.length === 0) {
        children.push({ type: "formatted", text: "" });
      } else {
        for (const seg of segments) {
          if (seg.kind === "text") {
            children.push({ type: "formatted", text: seg.text });
          } else {
            const answer = (seg.answer ?? seg.text).trim();
            children.push({
              type: "flashcard-blank",
              blankId: crypto.randomUUID(),
              answer,
              placeholder: seg.placeholder ?? "",
              alternativeAnswers: [],
              group: seg.group ?? 1,
              children: [{ type: "formatted", text: answer }],
            });
          }
        }
      }
      if (children.length === 0 || children[0].type !== "formatted") {
        children.unshift({ type: "formatted", text: "" });
      }
      if (children[children.length - 1].type !== "formatted") {
        children.push({ type: "formatted", text: "" });
      }
    } else {
      children.push({ type: "formatted", text: line });
    }
    return { type: "paragraph", children } as unknown as Descendant;
  });
}

function parseTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map(item => item.trim())
    ),
  ];
}

function parseOptions(raw: unknown): FlashcardOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: FlashcardOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const label = typeof obj.label === "string" ? obj.label.trim() : "";
    if (!label || typeof obj.isCorrect !== "boolean") continue;
    out.push({
      id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : crypto.randomUUID(),
      label,
      isCorrect: obj.isCorrect,
      ...(typeof obj.explanation === "string" && obj.explanation.trim()
        ? { explanation: obj.explanation.trim() }
        : {}),
    });
  }
  return out;
}

function formatCardSummary(card: Flashcard) {
  return {
    id: card.id,
    deckId: card.deckId,
    type: card.type,
    promptText: richTextPlainText(card.prompt),
    detailText: richTextPlainText(card.detail),
    data: card.data,
    tags: card.tags,
    difficulty: card.difficulty,
    status: card.status,
    dueTime: card.dueTime,
    lastReviewTime: card.lastReviewTime,
    reviewCount: card.reviewCount,
  };
}

function parsePositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

const flashcardQueryTool: HostTool = {
  name: "flashcard_query",
  risk: "read",
  description:
    "只读查询闪卡卡组列表及待复习数、按条件检索闪卡，或获取薄弱点诊断聚合数据（留存率、易忘卡排行、薄弱标签与近期高频错题）。",
  inputSchema: objectSchema(
    {
      scope: {
        type: "string",
        enum: ["decks", "cards", "diagnosis"],
        description: "查询范围：decks 卡组列表；cards 卡片检索；diagnosis 薄弱点诊断聚合数据。",
      },
      deckId: { type: "integer", minimum: 1, description: "可选卡组 ID。" },
      search: { type: "string", description: "scope=cards 时可选关键字。" },
      tag: { type: "string", description: "scope=cards 时可选标签筛选。" },
      statuses: {
        type: "array",
        items: { type: "string", enum: [...FLASHCARD_STATUSES] },
        description: "scope=cards 时可选状态过滤。",
      },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "返回卡片上限，默认 50。" },
      windowDays: {
        type: "integer",
        minimum: 7,
        maximum: 365,
        description: "scope=diagnosis 时统计窗口天数，默认 30。",
      },
    },
    ["scope"]
  ),
  async execute(input, context) {
    const commands = scopedFlashcardCommands(context);
    const scope = text(input, "scope") ?? "";
    try {
      if (scope === "decks") {
        const decks = await commands.flashcardListDecks();
        return ok({
          success: true,
          scope,
          count: decks.length,
          totalDue: decks.reduce((sum, deck) => sum + (deck.stats?.dueCards ?? 0), 0),
          decks,
        });
      }

      if (scope === "cards") {
        const deckId = parsePositiveInt(input.deckId);
        let deckIds: number[];
        if (deckId) {
          deckIds = [deckId];
        } else {
          const decks = await commands.flashcardListDecks();
          deckIds = decks.map(d => d.id);
        }
        const allCards = deckIds.length > 0 ? await commands.flashcardListCards({ deckIds }) : [];
        const search = text(input, "search")?.trim().toLowerCase();
        const tag = text(input, "tag")?.trim();
        const statuses = Array.isArray(input.statuses)
          ? new Set(
              input.statuses.filter((s): s is FlashcardStatus =>
                FLASHCARD_STATUSES.includes(s as FlashcardStatus)
              )
            )
          : null;
        const limit = Math.min(Math.max(integer(input, "limit") ?? 50, 1), 100);
        const filtered = allCards
          .filter(card => {
            if (statuses && statuses.size > 0 && !statuses.has(card.status)) return false;
            if (tag && !card.tags.includes(tag)) return false;
            if (search) {
              const hay =
                `${richTextPlainText(card.prompt)} ${card.data.answer ?? ""} ${card.tags.join(" ")}`.toLowerCase();
              if (!hay.includes(search)) return false;
            }
            return true;
          })
          .slice(0, limit);
        return ok({
          success: true,
          scope,
          count: filtered.length,
          cards: filtered.map(formatCardSummary),
        });
      }

      if (scope === "diagnosis") {
        const deckId = parsePositiveInt(input.deckId) ?? undefined;
        const windowDays = Math.min(Math.max(integer(input, "windowDays") ?? 30, 7), 365);
        const diagnosis = await commands.flashcardDiagnosis({ deckId, windowDays });
        return ok({ success: true, scope, diagnosis });
      }

      return failure("INVALID_SCOPE", `不支持的 scope：${scope}`);
    } catch (error) {
      return failure(
        "FLASHCARD_QUERY_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    }
  },
};

const flashcardPreparePracticeTool: HostTool = {
  name: "flashcard_prepare_practice",
  risk: "read",
  description:
    "基于已查到的真实闪卡 ID 列表准备一组「专项练习」入口卡片（纯只读、不修改 FSRS 排期、不写入任何数据），供用户在聊天卡片中一键进入专项练习。如需创建、拆分、修改或暂停闪卡，请使用 flashcard_manage。",
  inputSchema: objectSchema(
    {
      title: {
        type: "string",
        minLength: 1,
        description: "专项练习标题，例如「内存管理易忘卡专攻」。",
      },
      cardIds: {
        type: "array",
        items: { type: "integer", minimum: 1 },
        minItems: 1,
        maxItems: 100,
        description: "要纳入专项练习的真实闪卡 ID 列表（须来自 flashcard_query 结果）。",
      },
      reason: {
        type: "string",
        description: "可选简短说明（一句话概述练习重点）。",
      },
    },
    ["title", "cardIds"]
  ),
  async execute(input, context) {
    const commands = scopedFlashcardCommands(context);
    const title = text(input, "title")?.trim() ?? "";
    const rawIds = Array.isArray(input.cardIds) ? input.cardIds : [];
    const requestedIds = [
      ...new Set(
        rawIds
          .map(parsePositiveInt)
          .filter((id): id is number => id !== null)
          .slice(0, 100)
      ),
    ];
    if (!title || requestedIds.length === 0) {
      return failure("INVALID_PARAMS", "必须提供非空 title 与至少一个有效正整数 cardIds");
    }
    try {
      const found = await commands.flashcardGetCards(requestedIds);
      const validSet = new Set(found.map(card => card.id));
      const validIds = requestedIds.filter(id => validSet.has(id));
      if (validIds.length === 0) {
        return failure(
          "CARDS_NOT_FOUND",
          "提供的 cardIds 均不存在或已删除，请先通过 flashcard_query 获取真实卡片 ID"
        );
      }
      const reason = text(input, "reason")?.trim() || undefined;
      const payload = {
        title,
        cardIds: validIds,
        count: validIds.length,
        ...(reason ? { reason } : {}),
      };
      return ok(
        { success: true, ...payload },
        {
          render: {
            rendererKey: FLASHCARD_PRACTICE_RENDERER_KEY,
            payload,
          },
        }
      );
    } catch (error) {
      return failure(
        "FLASHCARD_PRACTICE_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    }
  },
};

const cardDraftSchema = {
  type: "object",
  properties: {
    type: {
      type: "string",
      enum: [...FLASHCARD_TYPES],
      description:
        "题型：qa、cloze（支持 {{c1::答案}} 分组）、single-choice、multiple-choice、boolean。",
    },
    prompt: { type: "string", minLength: 1, description: "题干文本。" },
    detail: { type: "string", description: "可选补充说明。" },
    answer: { type: "string", description: "qa 问答题参考答案。" },
    reversible: { type: "boolean", description: "qa 设为 true 时自动生成正反两张双向联卡。" },
    booleanAnswer: { type: "boolean", description: "boolean 判断题正确答案。" },
    options: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          label: { type: "string", minLength: 1 },
          isCorrect: { type: "boolean" },
          explanation: { type: "string" },
        },
        required: ["label", "isCorrect"],
        additionalProperties: false,
      },
    },
    hint: { type: "string" },
    explanation: { type: "string" },
    difficulty: { type: "string", enum: [...FLASHCARD_DIFFICULTIES] },
    tags: { type: "array", items: { type: "string", minLength: 1 } },
  },
  required: ["type", "prompt"],
  additionalProperties: false,
};

const flashcardManageTool: HostTool = {
  name: "flashcard_manage",
  risk: "write",
  description:
    "创建卡组，批量创建闪卡（支持分组 Cloze 自动拆子卡与双向问答联卡），以及修改、暂停/恢复或删除闪卡。执行前需经用户确认。",
  inputSchema: objectSchema(
    {
      action: {
        type: "string",
        enum: ["create_deck", "create_cards", "update_card", "set_suspended", "delete_card"],
        description: "要执行的写操作。",
      },
      deckId: { type: "integer", minimum: 1, description: "目标卡组 ID。" },
      name: { type: "string", minLength: 1, description: "create_deck 时的卡组名称。" },
      description: { type: "string" },
      emoji: { type: "string" },
      coverColor: { type: "string" },
      cards: {
        type: "array",
        items: cardDraftSchema,
        minItems: 1,
        maxItems: MAX_BATCH_CREATE,
        description: "create_cards 时待创建的闪卡列表。",
      },
      cardId: {
        type: "integer",
        minimum: 1,
        description: "update_card / set_suspended / delete_card 时的闪卡 ID。",
      },
      cardPatch: {
        type: "object",
        properties: {
          deckId: { type: "integer", minimum: 1 },
          type: { type: "string", enum: [...FLASHCARD_TYPES] },
          prompt: { type: "string", minLength: 1 },
          detail: { type: "string" },
          answer: { type: "string" },
          booleanAnswer: { type: "boolean" },
          options: cardDraftSchema.properties.options,
          hint: { type: "string" },
          explanation: { type: "string" },
          difficulty: { type: "string", enum: [...FLASHCARD_DIFFICULTIES] },
          tags: { type: "array", items: { type: "string", minLength: 1 } },
        },
        additionalProperties: false,
      },
      suspended: { type: "boolean", description: "set_suspended 时 true 暂停，false 恢复。" },
    },
    ["action"]
  ),
  async execute(input, context) {
    const commands = scopedFlashcardCommands(context);
    const action = text(input, "action") ?? "";
    try {
      if (action === "create_deck") {
        const name = text(input, "name")?.trim() ?? "";
        if (!name) return failure("INVALID_PARAMS", "create_deck 必须提供非空 name");
        const deck = await commands.flashcardCreateDeck({
          name,
          ...(text(input, "description") !== undefined
            ? { description: text(input, "description") }
            : {}),
          ...(text(input, "emoji") !== undefined ? { emoji: text(input, "emoji") } : {}),
          ...(text(input, "coverColor") !== undefined
            ? { coverColor: text(input, "coverColor") }
            : {}),
        });
        invalidateFlashcards();
        notifyToast(flashcardTranslator.t("tools.opCreateDeck"));
        return ok(
          { success: true, action, deckId: deck.id, deckName: deck.name, deck },
          {
            render: {
              rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
              payload: { action, deckId: deck.id, deckName: deck.name },
            },
          }
        );
      }

      if (action === "create_cards") {
        const deckId = parsePositiveInt(input.deckId);
        const rawCards = Array.isArray(input.cards) ? input.cards : [];
        if (!deckId || rawCards.length === 0) {
          return failure("INVALID_PARAMS", "create_cards 必须提供正整数 deckId 与非空 cards 数组");
        }
        if (rawCards.length > MAX_BATCH_CREATE)
          return failure("INVALID_PARAMS", `单次最多创建 ${MAX_BATCH_CREATE} 张闪卡`);
        const decks = await commands.flashcardListDecks();
        const deck = decks.find(d => d.id === deckId);
        if (!deck) return failure("DECK_NOT_FOUND", `卡组 ${deckId} 不存在`);

        const created: ReturnType<typeof formatCardSummary>[] = [];
        const failed: Array<{ index: number; error: string }> = [];

        for (const [index, raw] of rawCards.slice(0, MAX_BATCH_CREATE).entries()) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            failed.push({ index, error: "卡片格式无效" });
            continue;
          }
          const obj = raw as Record<string, unknown>;
          const type = obj.type as FlashcardType;
          const promptStr = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
          if (!FLASHCARD_TYPES.includes(type) || !promptStr) {
            failed.push({ index, error: "题型或题干无效" });
            continue;
          }
          const difficulty = FLASHCARD_DIFFICULTIES.includes(obj.difficulty as FlashcardDifficulty)
            ? (obj.difficulty as FlashcardDifficulty)
            : "standard";
          const prompt = textToPromptNodes(promptStr, type === "cloze");
          const detail =
            typeof obj.detail === "string" && obj.detail.trim()
              ? textToPromptNodes(obj.detail.trim())
              : undefined;
          const baseData: FlashcardData = {};
          if (typeof obj.answer === "string") baseData.answer = obj.answer.trim();
          if (typeof obj.booleanAnswer === "boolean") baseData.booleanAnswer = obj.booleanAnswer;
          if (typeof obj.hint === "string") baseData.hint = obj.hint.trim();
          if (typeof obj.explanation === "string") baseData.explanation = obj.explanation.trim();
          const options = parseOptions(obj.options);
          if (options) baseData.options = options;
          const tags = parseTags(obj.tags);

          try {
            const draft = { deckId, type, prompt, detail, data: { ...baseData }, difficulty, tags };
            validateMobileFlashcard(draft);
            const cards = await commands.flashcardCreateCards(
              expandFlashcardDraft<unknown, typeof draft>(draft, {
                reversible: obj.reversible === true,
                textToNodes: textToPromptNodes,
                plainText: richTextPlainText,
              })
            );
            created.push(...cards.map(formatCardSummary));
          } catch (error) {
            failed.push({ index, error: error instanceof Error ? error.message : String(error) });
          }
        }

        if (created.length > 0) {
          invalidateFlashcards();
          notifyToast(flashcardTranslator.t("tools.opCreateCards", { count: created.length }));
        }
        const items = created.slice(0, 6).map(c => ({
          id: c.id,
          type: c.type,
          promptText: c.promptText,
        }));
        return ok(
          {
            success: created.length > 0 && failed.length === 0,
            action,
            deckId,
            deckName: deck.name,
            createdCount: created.length,
            failedCount: failed.length,
            items,
            created,
            failed,
          },
          {
            render: {
              rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
              payload: {
                action,
                deckId,
                deckName: deck.name,
                createdCount: created.length,
                failedCount: failed.length,
                items,
              },
            },
          }
        );
      }

      if (action === "update_card") {
        const cardId = parsePositiveInt(input.cardId);
        const patch = input.cardPatch;
        if (!cardId || !patch || typeof patch !== "object" || Array.isArray(patch)) {
          return failure("INVALID_PARAMS", "update_card 必须提供正整数 cardId 与 cardPatch");
        }
        const existing = await commands.flashcardGetCard(cardId);
        if (!existing) return failure("CARD_NOT_FOUND", `闪卡 ${cardId} 不存在或已删除`);
        const raw = patch as Record<string, unknown>;
        if (typeof raw.prompt === "string" && !raw.prompt.trim())
          return failure("INVALID_PARAMS", "题干不能为空");
        if (raw.type !== undefined && !FLASHCARD_TYPES.includes(raw.type as FlashcardType))
          return failure("INVALID_PARAMS", "闪卡题型无效");
        const nextType = FLASHCARD_TYPES.includes(raw.type as FlashcardType)
          ? (raw.type as FlashcardType)
          : existing.type;
        const nextPrompt =
          typeof raw.prompt === "string" && raw.prompt.trim()
            ? textToPromptNodes(raw.prompt.trim(), nextType === "cloze")
            : existing.prompt;
        const nextDetail =
          typeof raw.detail === "string" ? textToPromptNodes(raw.detail.trim()) : existing.detail;
        const nextData: FlashcardData = { ...existing.data };
        if (typeof raw.answer === "string") {
          nextData.answer = raw.answer.trim();
          delete nextData.answerRich;
        }
        if (typeof raw.booleanAnswer === "boolean") nextData.booleanAnswer = raw.booleanAnswer;
        if (typeof raw.hint === "string") nextData.hint = raw.hint.trim();
        if (typeof raw.explanation === "string") {
          nextData.explanation = raw.explanation.trim();
          delete nextData.explanationRich;
        }
        const opts = parseOptions(raw.options);
        if (opts) nextData.options = opts;
        const draft = {
          deckId: parsePositiveInt(raw.deckId) ?? existing.deckId,
          type: nextType,
          prompt: nextPrompt,
          detail: nextDetail,
          data: nextData as Record<string, unknown>,
          difficulty: FLASHCARD_DIFFICULTIES.includes(raw.difficulty as FlashcardDifficulty)
            ? (raw.difficulty as FlashcardDifficulty)
            : existing.difficulty,
          tags: raw.tags !== undefined ? parseTags(raw.tags) : existing.tags,
        };
        validateMobileFlashcard(draft);
        const updated = await commands.flashcardUpdateCard(cardId, draft);
        invalidateFlashcards();
        notifyToast(flashcardTranslator.t("tools.opUpdateCard"));
        const summary = formatCardSummary(updated);
        const items = [{ id: summary.id, type: summary.type, promptText: summary.promptText }];
        return ok(
          { success: true, action, deckId: summary.deckId, card: summary, items },
          {
            render: {
              rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
              payload: { action, deckId: summary.deckId, items },
            },
          }
        );
      }

      if (action === "set_suspended") {
        const cardId = parsePositiveInt(input.cardId);
        if (!cardId || typeof input.suspended !== "boolean") {
          return failure(
            "INVALID_PARAMS",
            "set_suspended 必须提供正整数 cardId 与布尔值 suspended"
          );
        }
        const existing = await commands.flashcardGetCard(cardId);
        if (!existing) return failure("CARD_NOT_FOUND", `闪卡 ${cardId} 不存在或已删除`);
        const updated = await commands.flashcardUpdateCard(
          cardId,
          cardSuspensionPatch(existing, input.suspended)
        );
        invalidateFlashcards();
        notifyToast(
          input.suspended
            ? flashcardTranslator.t("tools.opSuspendCard")
            : flashcardTranslator.t("tools.opResumeCard")
        );
        const summary = formatCardSummary(updated);
        const items = [{ id: summary.id, type: summary.type, promptText: summary.promptText }];
        return ok(
          {
            success: true,
            action,
            deckId: summary.deckId,
            suspended: input.suspended,
            card: summary,
            items,
          },
          {
            render: {
              rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
              payload: { action, deckId: summary.deckId, suspended: input.suspended, items },
            },
          }
        );
      }

      if (action === "delete_card") {
        const cardId = parsePositiveInt(input.cardId);
        if (!cardId) return failure("INVALID_PARAMS", "delete_card 必须提供正整数 cardId");
        await commands.flashcardDeleteCard(cardId);
        invalidateFlashcards();
        notifyToast(flashcardTranslator.t("tools.opDeleteCard"));
        return ok(
          { success: true, action, cardId, deleted: true },
          {
            render: {
              rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
              payload: { action, cardId },
            },
          }
        );
      }

      return failure("INVALID_ACTION", `不支持的 action：${action}`);
    } catch (error) {
      return failure(
        "FLASHCARD_MANAGE_FAILED",
        error instanceof Error ? error.message : String(error)
      );
    }
  },
};

export const FLASHCARD_TOOLS: readonly HostTool[] = [
  flashcardQueryTool,
  flashcardPreparePracticeTool,
  flashcardManageTool,
];
