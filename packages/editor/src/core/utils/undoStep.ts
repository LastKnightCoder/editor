import type { Editor } from "slate";
import { HistoryEditor } from "slate-history";

/** 接管撤销的文档源（history: "external"）提供的撤销步切分 */
const splitters = new WeakMap<Editor, () => void>();

const transactions = new WeakMap<Editor, (run: () => void) => void>();

export function registerUndoStepSplitter(
  editor: Editor,
  split: () => void,
  transact?: (run: () => void) => void
): void {
  if (transact) transactions.set(editor, transact);
  splitters.set(editor, split);
}

/** `fn` 内的修改单独成一个撤销步，不与之前的输入合并 */
export function withNewUndoStep(editor: Editor, fn: () => void, { isolate = false } = {}): void {
  const split = splitters.get(editor);
  if (split) {
    split();
    try {
      const transact = transactions.get(editor);
      if (transact) transact(fn);
      else fn();
    } finally {
      if (isolate) split();
    }
    return;
  }
  if (HistoryEditor.isHistoryEditor(editor)) {
    HistoryEditor.withNewBatch(editor, fn);
    if (isolate) HistoryEditor.setSplittingOnce(editor, true);
    return;
  }
  fn();
}
