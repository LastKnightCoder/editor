import { cardSuspensionPatch } from "@tau/shared/flashcard-schedule";
import {
  createFlashcards,
  createFlashcardDeck,
  deleteFlashcard,
  deleteFlashcardDeck,
  getFlashcard,
  getFlashcardDeck,
  getFlashcardDiagnosis,
  getFlashcardReviewQueue,
  getFlashcardReviewStats,
  getFlashcardsByIds,
  listFlashcardDecks,
  listFlashcards,
  updateFlashcard,
  updateFlashcardDeck,
} from "@/commands/flashcard";
import { DAY_MS, startOfDay } from "@/features/flashcards/model";
import { invalidateFlashcardViews } from "@/features/flashcards/queries";
import { assertFlashcardDraft } from "@/features/flashcards/validateDraft";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import type {
  CreateFlashcardInput,
  Flashcard,
  FlashcardData,
  FlashcardDifficulty,
  FlashcardOption,
  FlashcardReferenceInput,
  FlashcardStatus,
  FlashcardType,
  ToolDefinition,
  ToolExecutionContext,
  ToolParameterSchema,
  UpdateFlashcardInput,
} from "@/types";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { toast } from "@tau/ui";
import { flashcardsTranslator } from "@/features/flashcards/i18n";
import { extractPlainText, parseTextWithBlanks, textToDescendants } from "@/utils/flashcard";
import type { MCPProviderDefinition } from "./types";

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

const flashcardCommands = {
  listFlashcardDecks,
  getFlashcardDeck,
  createFlashcardDeck,
  updateFlashcardDeck,
  deleteFlashcardDeck,
  listFlashcards,
  getFlashcard,
  getFlashcardsByIds,
  createFlashcards,
  updateFlashcard,
  deleteFlashcard,
  getFlashcardReviewQueue,
  getFlashcardReviewStats,
  getFlashcardDiagnosis,
};

const normalizeDb = (name?: string) => (name ?? "").replace(/\.db$/, "");

const isActiveDatabase = (databaseName: string) =>
  normalizeDb(useSettingStore.getState().setting.database.active) === normalizeDb(databaseName);

const requireDatabase = (context?: ToolExecutionContext): string => {
  if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
  return context.databaseName;
};

const parsePositiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

const parseTags = (value: unknown): string[] => {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
  ) {
    throw new Error("tags 必须是非空标签字符串数组");
  }
  return [...new Set(value.map(tag => tag.trim()))];
};

const parseOptions = (raw: unknown): FlashcardOption[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error("options 必须是选项数组");
  return raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`第 ${index + 1} 个选项格式无效`);
    }
    const obj = item as Record<string, unknown>;
    const label = typeof obj.label === "string" ? obj.label.trim() : "";
    if (!label || typeof obj.isCorrect !== "boolean") {
      throw new Error(`第 ${index + 1} 个选项必须包含非空 label 与布尔值 isCorrect`);
    }
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : crypto.randomUUID();
    return {
      id,
      label,
      isCorrect: obj.isCorrect,
      ...(typeof obj.explanation === "string" && obj.explanation.trim()
        ? { explanation: obj.explanation.trim() }
        : {}),
    };
  });
};

const parseReferences = (raw: unknown): FlashcardReferenceInput[] | undefined => {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error("references 必须是引用数组");
  return raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`第 ${index + 1} 条参考资料格式无效`);
    }
    const obj = item as Record<string, unknown>;
    const contentId = parsePositiveInt(obj.contentId);
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!contentId || !title) {
      throw new Error(`第 ${index + 1} 条参考资料必须包含正整数 contentId 与非空 title`);
    }
    return { refType: "content", contentId, title };
  });
};

const buildPromptDescendants = (type: FlashcardType, prompt: string) =>
  type === "cloze" ? parseTextWithBlanks(prompt) : textToDescendants(prompt);

const buildCardData = (raw: Record<string, unknown>): FlashcardData => {
  const data: FlashcardData = {};
  if (typeof raw.answer === "string") data.answer = raw.answer;
  if (typeof raw.booleanAnswer === "boolean") data.booleanAnswer = raw.booleanAnswer;
  if (typeof raw.explanation === "string") data.explanation = raw.explanation;
  if (typeof raw.hint === "string") data.hint = raw.hint;
  if (typeof raw.referenceNotes === "string") data.referenceNotes = raw.referenceNotes;
  const options = parseOptions(raw.options);
  if (options !== undefined) data.options = options;
  return data;
};

const buildCreateCardInputs = (
  deckId: number,
  raw: Record<string, unknown>
): CreateFlashcardInput[] => {
  const type = raw.type as FlashcardType;
  if (!FLASHCARD_TYPES.includes(type)) {
    throw new Error(`不支持的闪卡题型：${String(raw.type ?? "")}`);
  }
  if (typeof raw.prompt !== "string" || !raw.prompt.trim()) {
    throw new Error("prompt 题干不能为空");
  }
  const difficulty =
    raw.difficulty === undefined
      ? "standard"
      : FLASHCARD_DIFFICULTIES.includes(raw.difficulty as FlashcardDifficulty)
        ? (raw.difficulty as FlashcardDifficulty)
        : (() => {
            throw new Error(`无效的难度：${String(raw.difficulty)}`);
          })();
  const prompt = buildPromptDescendants(type, raw.prompt);
  const detail =
    typeof raw.detail === "string" && raw.detail.trim() ? textToDescendants(raw.detail) : undefined;
  const data = buildCardData(raw);
  const tags = parseTags(raw.tags);
  const references = raw.references !== undefined ? parseReferences(raw.references) : undefined;

  const baseInput: CreateFlashcardInput = {
    deckId,
    type,
    prompt,
    ...(detail ? { detail } : {}),
    data,
    tags,
    difficulty,
    ...(references ? { references } : {}),
  };
  assertFlashcardDraft(baseInput);

  return expandFlashcardDraft(
    { ...baseInput, data },
    {
      reversible: raw.reversible === true,
      textToNodes: textToDescendants,
      plainText: extractPlainText,
    }
  );
};

const formatCardSummary = (card: Flashcard) => ({
  id: card.id,
  deckId: card.deckId,
  type: card.type,
  promptText: extractPlainText(card.prompt),
  detailText: extractPlainText(card.detail),
  data: card.data,
  tags: card.tags,
  difficulty: card.difficulty,
  status: card.status,
  dueTime: card.dueTime,
  lastReviewTime: card.lastReviewTime,
  reviewCount: card.reviewCount,
  references: card.references.map(ref => ({
    id: ref.id,
    refType: ref.refType,
    contentId: ref.contentId,
    title: ref.title,
  })),
});

const cardOptionsSchema: ToolParameterSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      label: { type: "string", minLength: 1 },
      isCorrect: { type: "boolean" },
      explanation: { type: "string" },
    } as Record<string, ToolParameterSchema>,
    required: ["label", "isCorrect"],
    additionalProperties: false,
  },
  description: "single-choice / multiple-choice 选项列表。",
};

const cardDraftItemSchema: ToolParameterSchema = {
  type: "object",
  properties: {
    type: {
      type: "string",
      enum: [...FLASHCARD_TYPES],
      description:
        "题型：qa（问答）、cloze（填空，支持 {{c1::答案}} 分组或 {{blank:答案}}）、single-choice、multiple-choice、boolean。",
    },
    prompt: {
      type: "string",
      minLength: 1,
      description:
        "题干文本；cloze 填空题用 {{c1::答案}} / {{c2::答案}}（多组自动拆分独立子卡）或 {{blank:答案}} 标空。",
    },
    detail: { type: "string", description: "可选补充说明。" },
    answer: { type: "string", description: "qa 问答题的参考答案。" },
    reversible: {
      type: "boolean",
      description:
        "qa 问答题设为 true 时自动生成正反两张双向联卡（独立 FSRS 排期，同日自动搁置）。",
    },
    booleanAnswer: { type: "boolean", description: "boolean 判断题的正确答案。" },
    options: cardOptionsSchema,
    hint: { type: "string", description: "可选提示。" },
    explanation: { type: "string", description: "可选解析。" },
    referenceNotes: { type: "string", description: "可选参考备注。" },
    difficulty: { type: "string", enum: [...FLASHCARD_DIFFICULTIES] },
    tags: { type: "array", items: { type: "string", minLength: 1 } },
    references: {
      type: "array",
      items: {
        type: "object",
        properties: {
          contentId: { type: "integer", minimum: 1 },
          title: { type: "string", minLength: 1 },
        } as Record<string, ToolParameterSchema>,
        required: ["contentId", "title"],
        additionalProperties: false,
      },
      description: "可选关联的知识库正文引用（传 contents.id 与标题）。",
    },
  } as Record<string, ToolParameterSchema>,
  required: ["type", "prompt"],
  additionalProperties: false,
};

const refreshIfActive = (databaseName: string, toastMessage?: string) => {
  if (isActiveDatabase(databaseName)) {
    void invalidateFlashcardViews(queryClient, databaseName);
    if (toastMessage && typeof document !== "undefined") {
      toast.success(toastMessage);
    }
  }
};

const createTools = (): ToolDefinition[] => [
  {
    name: "flashcard_query",
    displayName: "查询闪卡卡组、队列与统计",
    risk: "read",
    description:
      "只读查询闪卡卡组列表及各组待复习计数、按条件筛选闪卡、获取待复习队列、近期复习统计，或获取薄弱点诊断聚合数据（留存率、易忘卡排行、薄弱标签与近期高频错题）。复习答题请在复习台完成。",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["decks", "cards", "due_queue", "stats", "diagnosis"],
          description:
            "查询范围：decks 卡组列表；cards 卡片检索；due_queue 待复习队列；stats 复习统计；diagnosis 薄弱点诊断聚合数据。",
        },
        deckId: {
          type: "integer",
          minimum: 1,
          description: "scope=cards / due_queue / diagnosis 时可选卡组 ID。",
        },
        search: {
          type: "string",
          description: "scope=cards 时可选关键字。",
        },
        tag: {
          type: "string",
          description: "scope=cards 时可选标签筛选。",
        },
        statuses: {
          type: "array",
          items: { type: "string", enum: [...FLASHCARD_STATUSES] },
          description: "scope=cards / due_queue 时可选状态过滤。",
        },
        includeUpcoming: {
          type: "boolean",
          description: "scope=due_queue 时是否包含尚未到期的卡片，默认 false。",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "返回卡片上限，默认 50，最大 100。",
        },
        sinceDays: {
          type: "integer",
          minimum: 1,
          maximum: 365,
          description: "scope=stats 时统计最近 N 天（含今天），默认 7。",
        },
        windowDays: {
          type: "integer",
          minimum: 7,
          maximum: 365,
          description: "scope=diagnosis 时统计窗口天数，默认 30。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["scope"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      requireDatabase(context);
      const scope = String(args.scope ?? "");
      const commands = bindDatabaseCommands(flashcardCommands, context);

      if (scope === "decks") {
        const decks = await commands.listFlashcardDecks();
        return {
          content: JSON.stringify({
            success: true,
            count: decks.length,
            totalDue: decks.reduce((sum, deck) => sum + (deck.stats?.dueCount ?? 0), 0),
            decks,
          }),
        };
      }

      if (scope === "cards") {
        const deckId =
          args.deckId !== undefined ? (parsePositiveInt(args.deckId) ?? undefined) : undefined;
        const limit = Math.min(
          Math.max(typeof args.limit === "number" ? Math.floor(args.limit) : 50, 1),
          100
        );
        const statuses = Array.isArray(args.statuses)
          ? (args.statuses.filter(s =>
              FLASHCARD_STATUSES.includes(s as FlashcardStatus)
            ) as FlashcardStatus[])
          : undefined;
        const cards = await commands.listFlashcards({
          deckId,
          search:
            typeof args.search === "string" && args.search.trim() ? args.search.trim() : undefined,
          tag: typeof args.tag === "string" && args.tag.trim() ? args.tag.trim() : undefined,
          statuses: statuses?.length ? statuses : undefined,
          limit,
        });
        return {
          content: JSON.stringify({
            success: true,
            count: cards.length,
            cards: cards.map(formatCardSummary),
          }),
        };
      }

      if (scope === "due_queue") {
        const deckId = args.deckId !== undefined ? (parsePositiveInt(args.deckId) ?? null) : null;
        const limit = Math.min(
          Math.max(typeof args.limit === "number" ? Math.floor(args.limit) : 50, 1),
          100
        );
        const statuses = Array.isArray(args.statuses)
          ? (args.statuses.filter(s =>
              FLASHCARD_STATUSES.includes(s as FlashcardStatus)
            ) as FlashcardStatus[])
          : undefined;
        const queue = await commands.getFlashcardReviewQueue({
          deckId,
          limit,
          includeUpcoming: args.includeUpcoming === true,
          statuses: statuses?.length ? statuses : undefined,
        });
        return {
          content: JSON.stringify({
            success: true,
            count: queue.length,
            cards: queue.map(formatCardSummary),
          }),
        };
      }

      if (scope === "stats") {
        const days = Math.min(
          Math.max(typeof args.sinceDays === "number" ? Math.floor(args.sinceDays) : 7, 1),
          365
        );
        const since = startOfDay(Date.now()) - (days - 1) * DAY_MS;
        const stats = await commands.getFlashcardReviewStats({ since });
        return {
          content: JSON.stringify({ success: true, scope, sinceDays: days, stats }),
        };
      }

      if (scope === "diagnosis") {
        const deckId =
          args.deckId !== undefined ? (parsePositiveInt(args.deckId) ?? undefined) : undefined;
        const windowDays = Math.min(
          Math.max(typeof args.windowDays === "number" ? Math.floor(args.windowDays) : 30, 7),
          365
        );
        const diagnosis = await commands.getFlashcardDiagnosis({ deckId, windowDays });
        return {
          content: JSON.stringify({ success: true, scope, diagnosis }),
        };
      }

      return {
        content: JSON.stringify({ success: false, error: `不支持的 scope：${scope}` }),
        isParameterError: true,
      };
    },
  },
  {
    name: "flashcard_prepare_practice",
    displayName: "准备专项练习入口",
    risk: "read",
    description:
      "基于已查到的真实闪卡 ID 列表准备一组「专项练习」入口卡片（纯只读、不修改 FSRS 排期、不写入任何数据），供用户在聊天卡片中一键进入专项练习。如需创建、拆分、修改或暂停闪卡，请使用 flashcard_manage。",
    parameters: {
      type: "object",
      properties: {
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
      } as Record<string, ToolParameterSchema>,
      required: ["title", "cardIds"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const title = typeof args.title === "string" ? args.title.trim() : "";
      const rawIds = Array.isArray(args.cardIds) ? args.cardIds : [];
      const requestedIds = [
        ...new Set(
          rawIds
            .map(parsePositiveInt)
            .filter((id): id is number => id !== null)
            .slice(0, 100)
        ),
      ];
      if (!title || requestedIds.length === 0) {
        return {
          content: JSON.stringify({
            success: false,
            error: "必须提供非空 title 与至少一个有效正整数 cardIds",
          }),
          isParameterError: true,
        };
      }
      const commands = bindDatabaseCommands(flashcardCommands, context);
      const found = await commands.getFlashcardsByIds(requestedIds, {
        includeReferenceContent: false,
      });
      const validSet = new Set(found.map(card => card.id));
      const validIds = requestedIds.filter(id => validSet.has(id));
      if (validIds.length === 0) {
        return {
          content: JSON.stringify({
            success: false,
            error: "提供的 cardIds 均不存在或已删除，请先通过 flashcard_query 获取真实卡片 ID",
          }),
          isParameterError: true,
        };
      }
      const reason =
        typeof args.reason === "string" && args.reason.trim() ? args.reason.trim() : undefined;
      return {
        content: JSON.stringify({
          success: true,
          title,
          cardIds: validIds,
          count: validIds.length,
          ...(reason ? { reason } : {}),
        }),
        metadata: {
          render: {
            rendererKey: FLASHCARD_PRACTICE_RENDERER_KEY,
            payload: {
              title,
              cardIds: validIds,
              count: validIds.length,
              reason,
              databaseName,
            },
          },
        },
      };
    },
  },
  {
    name: "flashcard_manage",
    displayName: "管理闪卡卡组与卡片",
    risk: "write",
    description:
      "创建/修改/删除闪卡卡组，批量创建闪卡（单次最多 20 张，支持 qa/cloze/single-choice/multiple-choice/boolean 五种题型与正文出处关联），以及修改、暂停/恢复或删除闪卡。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "create_deck",
            "update_deck",
            "delete_deck",
            "create_cards",
            "update_card",
            "delete_card",
            "set_suspended",
          ],
          description: "要执行的卡组或卡片写操作。",
        },
        deckId: {
          type: "integer",
          minimum: 1,
          description:
            "目标卡组 ID（update_deck/delete_deck/create_cards 必填，update_card 可选移动卡组）。",
        },
        name: { type: "string", minLength: 1, description: "卡组名称（create_deck 必填）。" },
        description: { type: "string", description: "卡组简介。" },
        emoji: { type: "string", description: "卡组图标 emoji。" },
        coverColor: { type: "string", description: "卡组颜色 hex。" },
        cards: {
          type: "array",
          items: cardDraftItemSchema,
          minItems: 1,
          maxItems: MAX_BATCH_CREATE,
          description: `action=create_cards 时必填，待创建闪卡数组（最多 ${MAX_BATCH_CREATE} 张）。`,
        },
        cardId: {
          type: "integer",
          minimum: 1,
          description: "update_card / delete_card / set_suspended 时必填的闪卡 ID。",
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
            options: cardOptionsSchema,
            hint: { type: "string" },
            explanation: { type: "string" },
            referenceNotes: { type: "string" },
            difficulty: { type: "string", enum: [...FLASHCARD_DIFFICULTIES] },
            tags: { type: "array", items: { type: "string", minLength: 1 } },
          } as Record<string, ToolParameterSchema>,
          additionalProperties: false,
          description: "action=update_card 时要修改的字段补丁。",
        },
        suspended: {
          type: "boolean",
          description: "action=set_suspended 时必填：true 暂停复习，false 恢复。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["action"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const action = String(args.action ?? "");
      const commands = bindDatabaseCommands(flashcardCommands, context);

      try {
        switch (action) {
          case "create_deck": {
            const name = typeof args.name === "string" ? args.name.trim() : "";
            if (!name) {
              return {
                content: JSON.stringify({ success: false, error: "create_deck 必须提供非空 name" }),
                isParameterError: true,
              };
            }
            const deck = await commands.createFlashcardDeck({
              name,
              ...(typeof args.description === "string" ? { description: args.description } : {}),
              ...(typeof args.emoji === "string" ? { emoji: args.emoji } : {}),
              ...(typeof args.coverColor === "string" ? { coverColor: args.coverColor } : {}),
            });
            refreshIfActive(databaseName, flashcardsTranslator.t("tools.opCreateDeck"));
            return {
              content: JSON.stringify({ success: true, action, deck }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: { action, deckId: deck.id, deckName: deck.name },
                },
              },
            };
          }

          case "update_deck": {
            const id = parsePositiveInt(args.deckId);
            if (!id) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "update_deck 必须提供正整数 deckId",
                }),
                isParameterError: true,
              };
            }
            const updated = await commands.updateFlashcardDeck({
              id,
              ...(typeof args.name === "string" && args.name.trim()
                ? { name: args.name.trim() }
                : {}),
              ...(typeof args.description === "string" ? { description: args.description } : {}),
              ...(typeof args.emoji === "string" ? { emoji: args.emoji } : {}),
              ...(typeof args.coverColor === "string" ? { coverColor: args.coverColor } : {}),
            });
            if (!updated) {
              return {
                content: JSON.stringify({ success: false, error: `卡组 ${id} 不存在或已删除` }),
              };
            }
            refreshIfActive(databaseName, flashcardsTranslator.t("tools.opUpdateDeck"));
            return {
              content: JSON.stringify({ success: true, action, deck: updated }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: { action, deckId: updated.id, deckName: updated.name },
                },
              },
            };
          }

          case "delete_deck": {
            const id = parsePositiveInt(args.deckId);
            if (!id) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "delete_deck 必须提供正整数 deckId",
                }),
                isParameterError: true,
              };
            }
            const deleted = await commands.deleteFlashcardDeck(id);
            if (!deleted) {
              return {
                content: JSON.stringify({ success: false, error: `卡组 ${id} 不存在或已删除` }),
              };
            }
            refreshIfActive(databaseName, flashcardsTranslator.t("tools.opDeleteDeck"));
            return {
              content: JSON.stringify({ success: true, action, deckId: id, deleted: true }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: { action, deckId: id },
                },
              },
            };
          }

          case "create_cards": {
            const deckId = parsePositiveInt(args.deckId);
            if (!deckId || !Array.isArray(args.cards) || args.cards.length === 0) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "create_cards 必须提供正整数 deckId 和非空 cards 数组",
                }),
                isParameterError: true,
              };
            }
            if (args.cards.length > MAX_BATCH_CREATE) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: `单次最多创建 ${MAX_BATCH_CREATE} 张闪卡`,
                }),
                isParameterError: true,
              };
            }
            const deck = await commands.getFlashcardDeck(deckId);
            if (!deck) {
              return {
                content: JSON.stringify({ success: false, error: `卡组 ${deckId} 不存在` }),
              };
            }

            const prepared: Array<{ index: number; inputs: CreateFlashcardInput[] }> = [];
            const failed: Array<{ index: number; error: string }> = [];
            for (const [index, raw] of args.cards.entries()) {
              if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
                failed.push({ index, error: "卡片格式无效" });
                continue;
              }
              try {
                prepared.push({
                  index,
                  inputs: buildCreateCardInputs(deckId, raw as Record<string, unknown>),
                });
              } catch (error) {
                failed.push({
                  index,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            }

            if (prepared.length === 0) {
              return {
                content: JSON.stringify({ success: false, action, created: [], failed }),
                isParameterError: true,
              };
            }

            const created: ReturnType<typeof formatCardSummary>[] = [];
            try {
              for (const item of prepared) {
                context?.signal?.throwIfAborted();
                try {
                  const cards = await commands.createFlashcards(item.inputs);
                  created.push(...cards.map(formatCardSummary));
                } catch (error) {
                  failed.push({
                    index: item.index,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }
            } finally {
              if (created.length > 0) {
                refreshIfActive(
                  databaseName,
                  flashcardsTranslator.t("tools.opCreateCards", { count: created.length })
                );
              }
            }

            return {
              content: JSON.stringify({
                success: created.length > 0 && failed.length === 0,
                action,
                deckId,
                deckName: deck.name,
                createdCount: created.length,
                failedCount: failed.length,
                created,
                failed,
              }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: {
                    action,
                    deckId,
                    deckName: deck.name,
                    createdCount: created.length,
                    failedCount: failed.length,
                    items: created.slice(0, 6).map(c => ({
                      id: c.id,
                      type: c.type,
                      promptText: c.promptText,
                    })),
                  },
                },
              },
            };
          }

          case "update_card": {
            const cardId = parsePositiveInt(args.cardId);
            const patch = args.cardPatch;
            if (!cardId || !patch || typeof patch !== "object" || Array.isArray(patch)) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "update_card 必须提供正整数 cardId 与 cardPatch 对象",
                }),
                isParameterError: true,
              };
            }
            const existing = await commands.getFlashcard(cardId);
            if (!existing) {
              return {
                content: JSON.stringify({ success: false, error: `闪卡 ${cardId} 不存在或已删除` }),
              };
            }
            const raw = patch as Record<string, unknown>;
            const nextType = (raw.type as FlashcardType | undefined) ?? existing.type;
            if (!FLASHCARD_TYPES.includes(nextType)) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: `无效的题型：${String(raw.type)}`,
                }),
                isParameterError: true,
              };
            }
            const nextPrompt =
              typeof raw.prompt === "string"
                ? buildPromptDescendants(nextType, raw.prompt)
                : existing.prompt;
            const nextDetail =
              typeof raw.detail === "string" ? textToDescendants(raw.detail) : existing.detail;
            const mergedData: FlashcardData = { ...existing.data, ...buildCardData(raw) };
            if (typeof raw.answer === "string") delete mergedData.answerRich;
            if (typeof raw.explanation === "string") delete mergedData.explanationRich;
            const nextTags = raw.tags !== undefined ? parseTags(raw.tags) : existing.tags;
            const nextDifficulty =
              raw.difficulty !== undefined
                ? (raw.difficulty as FlashcardDifficulty)
                : existing.difficulty;
            const nextDeckId =
              raw.deckId !== undefined
                ? (parsePositiveInt(raw.deckId) ?? existing.deckId)
                : existing.deckId;

            assertFlashcardDraft({
              type: nextType,
              prompt: nextPrompt,
              detail: nextDetail,
              data: mergedData,
              tags: nextTags,
              difficulty: nextDifficulty,
            });

            const updatePayload: UpdateFlashcardInput = {
              id: cardId,
              deckId: nextDeckId,
              type: nextType,
              prompt: nextPrompt,
              detail: nextDetail,
              data: mergedData,
              tags: nextTags,
              difficulty: nextDifficulty,
            };
            const updated = await commands.updateFlashcard(updatePayload);
            if (!updated) {
              return {
                content: JSON.stringify({ success: false, error: `闪卡 ${cardId} 更新失败` }),
              };
            }
            refreshIfActive(databaseName, flashcardsTranslator.t("tools.opUpdateCard"));
            const summary = formatCardSummary(updated);
            return {
              content: JSON.stringify({ success: true, action, card: summary }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: {
                    action,
                    deckId: summary.deckId,
                    items: [{ id: summary.id, type: summary.type, promptText: summary.promptText }],
                  },
                },
              },
            };
          }

          case "set_suspended": {
            const cardId = parsePositiveInt(args.cardId);
            if (!cardId || typeof args.suspended !== "boolean") {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "set_suspended 必须提供正整数 cardId 与布尔值 suspended",
                }),
                isParameterError: true,
              };
            }
            const existing = await commands.getFlashcard(cardId);
            if (!existing) {
              return {
                content: JSON.stringify({ success: false, error: `闪卡 ${cardId} 不存在或已删除` }),
              };
            }
            const updated = await commands.updateFlashcard({
              id: cardId,
              ...cardSuspensionPatch(existing, args.suspended),
            });
            if (!updated) {
              return {
                content: JSON.stringify({ success: false, error: `闪卡 ${cardId} 更新失败` }),
              };
            }
            refreshIfActive(
              databaseName,
              args.suspended
                ? flashcardsTranslator.t("tools.opSuspendCard")
                : flashcardsTranslator.t("tools.opResumeCard")
            );
            const summary = formatCardSummary(updated);
            return {
              content: JSON.stringify({ success: true, action, card: summary }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: {
                    action,
                    deckId: summary.deckId,
                    suspended: args.suspended,
                    items: [{ id: summary.id, type: summary.type, promptText: summary.promptText }],
                  },
                },
              },
            };
          }

          case "delete_card": {
            const cardId = parsePositiveInt(args.cardId);
            if (!cardId) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "delete_card 必须提供正整数 cardId",
                }),
                isParameterError: true,
              };
            }
            const deleted = await commands.deleteFlashcard(cardId);
            if (!deleted) {
              return {
                content: JSON.stringify({ success: false, error: `闪卡 ${cardId} 不存在或已删除` }),
              };
            }
            refreshIfActive(databaseName, flashcardsTranslator.t("tools.opDeleteCard"));
            return {
              content: JSON.stringify({ success: true, action, cardId, deleted: true }),
              metadata: {
                render: {
                  rendererKey: FLASHCARD_OPERATION_RENDERER_KEY,
                  payload: { action, cardId },
                },
              },
            };
          }

          default:
            return {
              content: JSON.stringify({ success: false, error: `不支持的 action：${action}` }),
              isParameterError: true,
            };
        }
      } catch (error) {
        return {
          content: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    },
  },
];

export const flashcardToolsProvider: MCPProviderDefinition = {
  id: "flashcard-tools",
  name: "闪卡工具",
  description: "查询卡组、待复习队列与统计，以及创建、编辑、暂停和删除闪卡与卡组。",
  defaultEnabled: true,
  tools: createTools,
};
