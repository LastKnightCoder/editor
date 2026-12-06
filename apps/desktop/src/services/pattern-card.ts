/**
 * 洞见「写成卡片」（KL-069）：地图上点一下，新建一张空卡片（连好标记涉及的几处）并打开。
 * 适用同一思路、缺一环、问了没写、还缺；卡片在写下内容前是草稿：空正文显示占位提示（不写进正文）；
 * 详情页真正关闭或窗口关闭时正文仍为空就撤回，标记回到未处理。
 */

import { captureInsightScope, type InsightScope } from "./insight-scope";
import type { Editor } from "slate";
import { toast } from "@tau/ui";
import { discardPatternCard, writePatternCard } from "@/commands/knowledge-insights";
import { closeInsightMaterialsForCard, openInsightMaterials } from "@/services/insight-materials";
import useSettingStore from "@/stores/useSettingStore";
import type { KnowledgeMark } from "@/types/knowledge-insights";
import { insightActionText } from "./insight-actions.i18n";
import { defaultCardEventBus } from "@/utils/event-bus/card-event-bus";
import { openEntity } from "./open-content";

interface PatternCardDraft {
  nodeId: number;
  markId: string;
  databaseName: string;
  scope: InsightScope;
  placeholder: string;
  /** 详情页登记：正文现在是否还空着；没登记（详情页没打开过）视为空 */
  isBlank?: () => boolean;
  /** 详情页登记：卡片 Slate 编辑器，供右栏「洞见材料」一键插入引用与提纲 */
  getEditor?: () => Editor | null | undefined;
}

const drafts = new Map<string, PatternCardDraft>();
const editorListeners = new Set<() => void>();
export const subscribePatternCardEditors = (listener: () => void) => {
  editorListeners.add(listener);
  return () => {
    editorListeners.delete(listener);
  };
};
const draftKey = (id: number) => `${activeDatabase()}:${id}`;

const activeDatabase = () => useSettingStore.getState().setting.database.active;

/** 空卡片的占位提示：按标记类型说清要写什么，后接 AI 的理由 */
export function patternCardPlaceholder(
  mark: Pick<KnowledgeMark, "kind" | "text" | "why" | "missing">,
  t: typeof insightActionText = insightActionText
): string {
  const text = (mark.text ?? "").replace(/^还缺[:：]\s*/, "");
  const head =
    mark.kind === "chain"
      ? t("pattern.placeholder.chain", { text: mark.missing?.text ?? "" })
      : mark.kind === "asked"
        ? t("pattern.placeholder.asked", { text })
        : mark.kind === "gap"
          ? t("pattern.placeholder.gap", { text })
          : t("pattern.placeholder.pattern", { text });
  return [head, mark.why].filter(Boolean).join("。");
}

export async function startPatternCard(nodeId: number, mark: KnowledgeMark): Promise<void> {
  const databaseName = activeDatabase();
  const scope = captureInsightScope();
  const card = await writePatternCard(nodeId, mark.id);
  if (!scope.isCurrent()) return;
  drafts.set(draftKey(card.id), {
    scope,
    nodeId,
    markId: mark.id,
    databaseName,
    placeholder: patternCardPlaceholder(mark),
  });
  if (activeDatabase() === databaseName) {
    defaultCardEventBus.createEditor().publishCardEvent("card:created", card);
  }
  try {
    await openEntity({ kind: "card", id: card.id });
    try {
      if (scope.isCurrent()) openInsightMaterials({ cardId: card.id, nodeId, mark });
    } catch {
      // 非主窗口或测试环境跳过右栏打开
    }
  } catch (error) {
    settlePatternCard(card.id);
    throw error;
  }
}

/** 草稿卡片的占位提示；不是草稿时为 null */
export const patternCardPlaceholderOf = (cardId: number) =>
  drafts.get(draftKey(cardId))?.placeholder ?? null;

/** 读取草稿卡片当前挂载的 Slate 编辑器（右栏插入引用 / 提纲用） */
export const getPatternCardEditor = (cardId: number): Editor | null =>
  drafts.get(draftKey(cardId))?.scope.isCurrent()
    ? (drafts.get(draftKey(cardId))?.getEditor?.() ?? null)
    : null;

/** 详情页挂上「正文是否还空着」与编辑器引用（再次登记覆盖） */
export function watchPatternCard(
  cardId: number,
  isBlank: () => boolean,
  getEditor?: () => Editor | null | undefined
): void {
  const draft = drafts.get(draftKey(cardId));
  if (draft) {
    draft.isBlank = isBlank;
    if (getEditor) draft.getEditor = getEditor;
    editorListeners.forEach(listener => listener());
  }
}

/** 离开草稿卡片：写了内容就转正，不再是草稿；还空着就撤回 */
export function settlePatternCard(cardId: number): void {
  const draft = drafts.get(draftKey(cardId));
  if (!draft) return;
  drafts.delete(draftKey(cardId));
  editorListeners.forEach(listener => listener());
  try {
    closeInsightMaterialsForCard(cardId);
  } catch {
    // 非主窗口或测试环境忽略
  }
  if (!(draft.isBlank?.() ?? true)) return;
  // 撤回走当前库；已经切库时那张空卡片留在原库，不跨库删
  if (!draft.scope.isCurrent()) return;
  discardPatternCard(draft.nodeId, draft.markId, cardId)
    .then(card => {
      if (card && activeDatabase() === draft.databaseName) {
        defaultCardEventBus.createEditor().publishCardEvent("card:deleted", card);
      }
    })
    .catch(error =>
      toast.error(error instanceof Error ? error.message : insightActionText("emptyCardUndoFailed"))
    );
}

export function releasePatternCardDraft(cardId: number): void {
  drafts.delete(draftKey(cardId));
  editorListeners.forEach(listener => listener());
  closeInsightMaterialsForCard(cardId);
}

useSettingStore.subscribe((next, previous) => {
  if (next.setting.database.active !== previous.setting.database.active) {
    drafts.clear();
    editorListeners.forEach(listener => listener());
  }
});

// 关窗时还空着的草稿一并撤回；IPC 在渲染进程销毁前发出即可由主进程执行完
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    for (const key of [...drafts.keys()])
      settlePatternCard(Number(key.slice(key.lastIndexOf(":") + 1)));
  });
}
