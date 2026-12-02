import type { Descendant } from "slate";

export function createWhiteboardSearchText() {
  const contents = new Map<string, readonly Descendant[]>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: (id: string) => contents.get(id),
    set(id: string, content: readonly Descendant[]) {
      if (contents.get(id) === content) return;
      contents.set(id, content);
      notify();
    },
    remove(id: string) {
      if (contents.delete(id)) notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
