/**
 * 全局「划词制卡」轻浮层入口桥（编辑器选区 / PDF 划线 / 伴读共用）。
 * 由 FlashcardCreationHost 挂载弹窗，避免各业务页面直接耦合闪卡编辑组件。
 */

import { useSyncExternalStore } from "react";
import useSettingStore from "@/stores/useSettingStore";
import { currentCommandScope, type CommandScope } from "./command-context";
import type { FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";

export interface QuickCaptureFlashcardRequest {
  id: number;
  scope: CommandScope;
  selectedText: string;
  contextText?: string;
  sourceAnchor: FlashcardSourceAnchor;
  contentId?: number;
  defaultDeckId?: number;
  defaultMode?: "cloze" | "qa" | "reversible";
}

let current: QuickCaptureFlashcardRequest | null = null;
let seq = 0;
let unsubscribeDatabase: (() => void) | undefined;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export function openQuickCaptureFlashcard(
  input: Omit<QuickCaptureFlashcardRequest, "id" | "scope">
): void {
  const selectedText = input.selectedText.trim();
  if (!selectedText) return;
  unsubscribeDatabase?.();
  const databaseName = useSettingStore.getState().setting.database.active;
  current = {
    ...input,
    scope: { ...currentCommandScope(), databaseName },
    id: ++seq,
    selectedText,
    contextText: input.contextText?.trim() || selectedText,
  };
  unsubscribeDatabase = useSettingStore.subscribe(state => {
    if (state.setting.database.active !== databaseName) closeQuickCaptureFlashcard();
  });
  emit();
}

export function closeQuickCaptureFlashcard(): void {
  if (!current) return;
  current = null;
  unsubscribeDatabase?.();
  unsubscribeDatabase = undefined;
  emit();
}

export function useQuickCaptureFlashcardRequest(): QuickCaptureFlashcardRequest | null {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current
  );
}

export function assertQuickCaptureFlashcardRequest(request: QuickCaptureFlashcardRequest): void {
  request.scope.signal?.throwIfAborted();
  if (
    current?.id !== request.id ||
    useSettingStore.getState().setting.database.active !== request.scope.databaseName
  ) {
    throw new Error("数据库已切换，请重新发起制卡");
  }
}
