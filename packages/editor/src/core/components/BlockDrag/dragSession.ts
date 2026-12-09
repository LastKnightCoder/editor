import { useSyncExternalStore } from "react";
import type { Editor, Element, Path } from "slate";
import type { BlockDropSide, DragPreviewData } from "../../api/drag";

export const EDITOR_DRAG_TYPE = "editor-item";

export interface BlockDragItem {
  sourceEditor: Editor;
  dragPath: Path;
  dragElementSnapshot: Element;
  preview: DragPreviewData;
}

interface SideDropRecord {
  target: Element;
  side: BlockDropSide;
}

const sideDropBySource = new WeakMap<Editor, SideDropRecord>();
const listenersBySource = new WeakMap<Editor, Set<() => void>>();

const notify = (sourceEditor: Editor) => {
  const listeners = listenersBySource.get(sourceEditor);
  if (!listeners) return;
  for (const listener of listeners) listener();
};

export function setActiveSideDrop(
  sourceEditor: Editor,
  target: Element,
  side: BlockDropSide
): void {
  const prev = sideDropBySource.get(sourceEditor);
  if (prev?.target === target && prev.side === side) return;
  sideDropBySource.set(sourceEditor, { target, side });
  notify(sourceEditor);
}

/** 传入 target 时只清理该目标持有的状态，避免前一个目标离开时覆盖新目标的激活态。 */
export function clearActiveSideDrop(sourceEditor: Editor, target?: Element): void {
  const prev = sideDropBySource.get(sourceEditor);
  if (!prev) return;
  if (target && prev.target !== target) return;
  sideDropBySource.delete(sourceEditor);
  notify(sourceEditor);
}

export function useActiveSideDrop(sourceEditor: Editor): BlockDropSide | null {
  return useSyncExternalStore(
    listener => {
      let set = listenersBySource.get(sourceEditor);
      if (!set) {
        set = new Set();
        listenersBySource.set(sourceEditor, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    () => sideDropBySource.get(sourceEditor)?.side ?? null,
    () => null
  );
}
