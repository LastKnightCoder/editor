import { useMemo } from "react";
import { useLocalStorageState, useMemoizedFn } from "ahooks";
import type { VLResource } from "@/types/vibe-learning";

export interface NotebookChatScope {
  /** 已转换出文本、可参与检索的资料 */
  readyResources: VLResource[];
  /** 当前勾选参与对话的资料 */
  selectedResources: VLResource[];
  /** 当前勾选参与对话的资料 ID */
  selectedResourceIds: number[];
  /** 是否处于部分勾选态（至少排除了一份已就绪资料） */
  isScoped: boolean;
  /** 存在已就绪资料但用户全部取消勾选 */
  isEmptySelection: boolean;
  isSelected: (resourceId: number) => boolean;
  isReady: (resource: VLResource) => boolean;
  toggle: (resourceId: number) => void;
  selectAll: () => void;
  clearAll: () => void;
}

/**
 * Notebook 对话资料范围状态：按 mainDbName + projectId 记住「被排除的资料 ID」。
 * 存排除列表而非白名单，确保新加入并处理完成的资料默认自动参与对话。
 */
export function useNotebookChatScope(
  mainDbName: string,
  projectId: number,
  resources: VLResource[]
): NotebookChatScope {
  const [excludedIds, setExcludedIds] = useLocalStorageState<number[]>(
    `vibe-learning-chat-excluded-${mainDbName}-${projectId}`,
    { defaultValue: [], listenStorageChange: true }
  );

  const readyResources = useMemo(
    () => resources.filter(resource => Boolean(resource.markdownPath)),
    [resources]
  );

  const excludedSet = useMemo(() => {
    const validIds = new Set(readyResources.map(r => r.id));
    return new Set((Array.isArray(excludedIds) ? excludedIds : []).filter(id => validIds.has(id)));
  }, [excludedIds, readyResources]);

  const selectedResources = useMemo(
    () => readyResources.filter(resource => !excludedSet.has(resource.id)),
    [readyResources, excludedSet]
  );

  const selectedResourceIds = useMemo(
    () => selectedResources.map(resource => resource.id),
    [selectedResources]
  );

  const isScoped = readyResources.length > 0 && selectedResources.length < readyResources.length;
  const isEmptySelection = readyResources.length > 0 && selectedResources.length === 0;

  const isSelected = useMemoizedFn((resourceId: number) => !excludedSet.has(resourceId));
  const isReady = useMemoizedFn((resource: VLResource) => Boolean(resource.markdownPath));

  const toggle = useMemoizedFn((resourceId: number) => {
    if (!readyResources.some(r => r.id === resourceId)) return;
    setExcludedIds(prev => {
      const current = new Set(Array.isArray(prev) ? prev : []);
      if (current.has(resourceId)) current.delete(resourceId);
      else current.add(resourceId);
      return Array.from(current);
    });
  });

  const selectAll = useMemoizedFn(() => {
    setExcludedIds([]);
  });

  const clearAll = useMemoizedFn(() => {
    setExcludedIds(readyResources.map(r => r.id));
  });

  return {
    readyResources,
    selectedResources,
    selectedResourceIds,
    isScoped,
    isEmptySelection,
    isSelected,
    isReady,
    toggle,
    selectAll,
    clearAll,
  };
}
