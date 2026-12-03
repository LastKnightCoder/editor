import { KeyedQueue } from "./keyed-queue";
import { storageGet } from "../shared/chrome-storage";
import type { Descendant } from "slate";
import { EMPTY_NOTE } from "../note/draft";
import {
  noteDraftKey,
  noteMetaKey,
  notePendingKey,
  type PendingExcerpt,
} from "../shared/note-storage";

/** 同一页的生产者与消费者都经 service worker 串行提交。 */
export class NoteQueue {
  private readonly queue = new KeyedQueue();

  clearSavedDraft(url: string, expected: Descendant[]): Promise<boolean> {
    return this.queue.run(notePendingKey(url), async () => {
      const current = await storageGet<Descendant[]>(noteDraftKey(url));
      if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
      await chrome.storage.local.set({ [noteDraftKey(url)]: EMPTY_NOTE });
      return true;
    });
  }

  append(url: string, markdown: string) {
    const key = notePendingKey(url);
    return this.queue.run(key, async () => {
      const pending = (await storageGet<PendingExcerpt[]>(key)) ?? [];
      await chrome.storage.local.set({
        [key]: [...pending, { id: crypto.randomUUID(), markdown }],
      });
    });
  }

  commit(url: string, expected: PendingExcerpt[], draft: Descendant[], title: string) {
    const key = notePendingKey(url);
    return this.queue.run(key, async () => {
      const pending = (await storageGet<PendingExcerpt[]>(key)) ?? [];
      if (!expected.length || expected.length > pending.length) return false;
      const matches = expected.every((item, index) => {
        const current = pending[index];
        return typeof item === "string"
          ? current === item
          : typeof current === "object" && current.id === item.id;
      });
      if (!matches) return false;
      await chrome.storage.local.set({
        [noteDraftKey(url)]: draft,
        [noteMetaKey(url)]: { title, updatedAt: Date.now() },
        [key]: pending.slice(expected.length),
      });
      return true;
    });
  }
}
