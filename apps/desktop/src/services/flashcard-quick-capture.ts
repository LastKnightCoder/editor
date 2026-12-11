/**
 * 全局「划词制卡」轻浮层入口桥（编辑器选区 / PDF 划线 / 伴读共用）。
 * 由 FlashcardCreationHost 挂载弹窗，避免各业务页面直接耦合闪卡编辑组件。
 */

import { useSyncExternalStore } from "react";
import useSettingStore from "@/stores/useSettingStore";
import {
  currentCommandScope,
  subscribeDatabaseConnections,
  type CommandScope,
} from "./command-context";
import {
  assertMaterialActionActive,
  captureMaterialActionScope,
  isMaterialActionActive,
  type MaterialActionScope,
} from "./material-action-scope";
import type { FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";

export interface QuickCaptureFlashcardRequest {
  id: number;
  scope: MaterialActionScope;
  selectedText: string;
  contextText?: string;
  sourceAnchor: FlashcardSourceAnchor;
  contentId?: number;
  defaultDeckId?: number;
  defaultMode?: "cloze" | "qa" | "reversible";
}

let current: QuickCaptureFlashcardRequest | null = null;
let seq = 0;
let unsubscribeSource: (() => void) | undefined;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export function openQuickCaptureFlashcard(
  input: Omit<QuickCaptureFlashcardRequest, "id" | "scope">,
  sourceScope?: CommandScope
): void {
  const selectedText = input.selectedText.trim();
  if (!selectedText) return;
  const scope = captureMaterialActionScope(
    sourceScope ?? {
      ...currentCommandScope(),
      databaseName: useSettingStore.getState().setting.database.active,
    }
  );
  assertMaterialActionActive(scope);
  unsubscribeSource?.();
  current = {
    ...input,
    scope,
    id: ++seq,
    selectedText,
    contextText: input.contextText?.trim() || selectedText,
  };
  const closeInvalid = () => {
    if (!isMaterialActionActive(scope)) closeQuickCaptureFlashcard();
  };
  const unsubscribeDatabase = useSettingStore.subscribe(closeInvalid);
  const unsubscribeConnections = subscribeDatabaseConnections(closeInvalid);
  scope.signal?.addEventListener("abort", closeInvalid, { once: true });
  unsubscribeSource = () => {
    unsubscribeDatabase();
    unsubscribeConnections();
    scope.signal?.removeEventListener("abort", closeInvalid);
  };
  emit();
}

export function closeQuickCaptureFlashcard(): void {
  if (!current) return;
  current = null;
  unsubscribeSource?.();
  unsubscribeSource = undefined;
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
  assertMaterialActionActive(request.scope);
  if (current?.id !== request.id) {
    throw new Error("数据库已切换，请重新发起制卡");
  }
}
