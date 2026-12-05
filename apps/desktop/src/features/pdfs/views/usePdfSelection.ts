/**
 * 列表多选：勾选 / ⌘ 点击切换单项，Shift 点击从上次的锚点连选到当前项（按可见顺序）。
 * 可见集合变化（切筛选、删除）时剔除已不可见的项，保证批量动作只作用在看得见的文件上。
 */

import { useCallback, useEffect, useState, type MouseEvent } from "react";
import type { PdfEntry } from "../model";

export function usePdfSelection(visible: PdfEntry[]) {
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set());
  const [anchor, setAnchor] = useState<number | null>(null);

  useEffect(() => {
    setSelected(current => {
      if (!current.size) return current;
      const ids = new Set(visible.map(e => e.id));
      const next = new Set([...current].filter(id => ids.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [visible]);

  const toggle = useCallback(
    (entry: PdfEntry, event: Pick<MouseEvent, "shiftKey">) => {
      setSelected(current => {
        const next = new Set(current);
        const ids = visible.map(e => e.id);
        const from = anchor == null ? -1 : ids.indexOf(anchor);
        const to = ids.indexOf(entry.id);
        if (event.shiftKey && from >= 0 && to >= 0) {
          const [start, end] = from < to ? [from, to] : [to, from];
          for (const id of ids.slice(start, end + 1)) next.add(id);
          return next;
        }
        if (next.has(entry.id)) next.delete(entry.id);
        else next.add(entry.id);
        return next;
      });
      if (!event.shiftKey || anchor == null) setAnchor(entry.id);
    },
    [visible, anchor]
  );

  const clear = useCallback(() => {
    setSelected(new Set());
    setAnchor(null);
  }, []);
  const selectAll = useCallback(() => setSelected(new Set(visible.map(e => e.id))), [visible]);

  return { selected, toggle, clear, selectAll };
}
