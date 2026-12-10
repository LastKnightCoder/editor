/**
 * 列表 / 树通用批量选择状态机：
 * - 支持显式切换多选模式（常态零占位）、⌘/Ctrl 点选、Shift 区间连选、分组全选与 ⌘A 全选；
 * - 可见集合缩窄（切标签、搜索、删除）时自动剔除不可见勾选，保证「所见即所删」；
 * - Esc 经 PageProvider 的 useOverlayDismiss 按 LIFO 退场；Backspace/Delete 唤起确认回调。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useOverlayDismiss } from "@/page/PageProvider";
import { usePageKeydown } from "@/page/usePageKeydown";

export function toggleSelectionRange<K>(
  current: ReadonlySet<K>,
  visibleKeys: readonly K[],
  key: K,
  anchor: K | null,
  shiftKey: boolean
): { selected: Set<K>; anchor: K } {
  const next = new Set(current);
  if (shiftKey && anchor !== null) {
    const from = visibleKeys.indexOf(anchor);
    const to = visibleKeys.indexOf(key);
    if (from >= 0 && to >= 0) {
      const [start, end] = from < to ? [from, to] : [to, from];
      for (const itemKey of visibleKeys.slice(start, end + 1)) next.add(itemKey);
      return { selected: next, anchor };
    }
  }
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return { selected: next, anchor: key };
}

export function pruneSelection<K>(
  current: ReadonlySet<K>,
  visibleKeys: readonly K[]
): ReadonlySet<K> {
  if (current.size === 0) return current;
  const valid = new Set(visibleKeys);
  const next = new Set([...current].filter(key => valid.has(key)));
  return next.size === current.size ? current : next;
}

export function toggleSelectionGroup<K>(current: ReadonlySet<K>, groupKeys: readonly K[]): Set<K> {
  const next = new Set(current);
  if (groupKeys.length === 0) return next;
  const allSelected = groupKeys.every(key => next.has(key));
  for (const key of groupKeys) {
    if (allSelected) next.delete(key);
    else next.add(key);
  }
  return next;
}

export interface UseBatchSelectionOptions<K> {
  /** 键盘快捷键（⌘A / ⌫）是否启用：有弹窗或非当前视图时关闭 */
  shortcutsEnabled?: boolean;
  /** 资料库或项目切换时清空选择 */
  scopeKey?: string;
  /** 按下 ⌫ / Delete 时触发（仅 selected.size > 0） */
  onRequestDelete?: () => void;
  /** ⌘A 或「全选」实际选中的键集合，默认取 visibleKeys */
  selectAllKeys?: readonly K[];
  /** 全选后提示（如文章无限滚动分页提示仅选已加载项） */
  onSelectAllShortcut?: (count: number) => void;
  /** 树的折叠只改变区间顺序，不改变可保留的挂载集合。 */
  getRangeKeys?: () => readonly K[];
}

export interface BatchSelectionController<K> {
  selecting: boolean;
  selected: ReadonlySet<K>;
  toggleMode(): void;
  enterWith(key: K): void;
  toggle(key: K, shiftKey?: boolean): void;
  toggleGroup(keys: readonly K[]): void;
  toggleAll(): void;
  selectAll(): void;
  clear(): void;
  replaceSelected(keys: Iterable<K>, keepMode?: boolean): void;
}

export function useBatchSelection<K>(
  visibleKeys: readonly K[],
  options: UseBatchSelectionOptions<K> = {}
): BatchSelectionController<K> {
  const {
    shortcutsEnabled = true,
    scopeKey,
    onRequestDelete,
    selectAllKeys,
    onSelectAllShortcut,
    getRangeKeys,
  } = options;
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<K>>(() => new Set());
  const anchorRef = useRef<K | null>(null);
  const selecting = selectMode || selected.size > 0;
  const allTargetKeys = selectAllKeys ?? visibleKeys;

  const clear = useCallback(() => {
    setSelectMode(false);
    setSelected(new Set());
    anchorRef.current = null;
  }, []);

  // 切资料库 / 切项目时清空多选态
  const prevScopeRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      clear();
    }
  }, [scopeKey, clear]);

  // 可见集合变化时剔除已不可见的勾选，避免误删过滤外的条目
  useEffect(() => {
    setSelected(current => pruneSelection(current, visibleKeys));
  }, [visibleKeys, selected]);

  const toggleMode = useCallback(() => {
    setSelectMode(prev => {
      const next = !(prev || selected.size > 0);
      if (!next) {
        setSelected(new Set());
        anchorRef.current = null;
      }
      return next;
    });
  }, [selected.size]);

  const enterWith = useCallback((key: K) => {
    setSelectMode(true);
    setSelected(current => {
      const next = new Set(current);
      next.add(key);
      return next;
    });
    anchorRef.current = key;
  }, []);

  const toggle = useCallback(
    (key: K, shiftKey = false) => {
      setSelectMode(true);
      setSelected(current => {
        const result = toggleSelectionRange(
          current,
          getRangeKeys?.() ?? visibleKeys,
          key,
          anchorRef.current,
          shiftKey
        );
        anchorRef.current = result.anchor;
        return result.selected;
      });
    },
    [visibleKeys, getRangeKeys]
  );

  const toggleGroup = useCallback((keys: readonly K[]) => {
    setSelectMode(true);
    setSelected(current => toggleSelectionGroup(current, keys));
  }, []);

  const selectAll = useCallback(() => {
    if (allTargetKeys.length === 0) return;
    setSelectMode(true);
    setSelected(new Set(allTargetKeys));
  }, [allTargetKeys]);

  const toggleAll = useCallback(() => {
    if (allTargetKeys.length === 0) return;
    setSelectMode(true);
    setSelected(current => {
      const allSelected = allTargetKeys.every(key => current.has(key));
      return allSelected ? new Set() : new Set(allTargetKeys);
    });
  }, [allTargetKeys]);

  const replaceSelected = useCallback((keys: Iterable<K>, keepMode = false) => {
    const next = new Set(keys);
    setSelected(next);
    if (next.size === 0 && !keepMode) {
      setSelectMode(false);
      anchorRef.current = null;
    } else if (next.size > 0 || keepMode) {
      setSelectMode(true);
    }
  }, []);

  // Esc 退场经页面栈 LIFO 仲裁，先关弹层再退多选
  useOverlayDismiss(clear, selecting);

  // ⌘/Ctrl+A 全选当前可见项；⌫ / Delete 唤起删除确认
  usePageKeydown(e => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") {
      if (allTargetKeys.length === 0) return;
      e.preventDefault();
      setSelectMode(true);
      setSelected(new Set(allTargetKeys));
      onSelectAllShortcut?.(allTargetKeys.length);
      return;
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "Backspace" || e.key === "Delete") &&
      selected.size > 0
    ) {
      e.preventDefault();
      onRequestDelete?.();
    }
  }, shortcutsEnabled);

  return {
    selecting,
    selected,
    toggleMode,
    enterWith,
    toggle,
    toggleGroup,
    toggleAll,
    selectAll,
    clear,
    replaceSelected,
  };
}
