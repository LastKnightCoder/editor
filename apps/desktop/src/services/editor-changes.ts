import type { Editor } from "slate";

interface EditorObserver {
  original: Editor["onChange"];
  notify: Editor["onChange"];
  listeners: Set<() => void>;
}
const observers = new WeakMap<Editor, EditorObserver>();

/** 观察模型提交，多个视图共享订阅，不依赖 DOM 输入事件顺序。 */
export function subscribeEditorChanges(editor: Editor, listener: () => void): () => void {
  let observer = observers.get(editor);
  if (!observer) {
    const original = editor.onChange;
    const listeners = new Set<() => void>();
    const notify: Editor["onChange"] = options => {
      original(options);
      for (const onChange of [...listeners]) onChange();
    };
    observer = { original, notify, listeners };
    observers.set(editor, observer);
    editor.onChange = notify;
  }
  const current = observer;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    if (!current.listeners.size && editor.onChange === current.notify) {
      editor.onChange = current.original;
      observers.delete(editor);
    }
  };
}
