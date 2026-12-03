/**
 * 标注的本机缓存与发件箱：Tau 是真相源，扩展按页缓存一份。
 * 没连上 Tau 时照常保存到本机并记为待同步，就绪后按页补发整页快照（annotations.sync 是快照语义）。
 */
import {
  COMPANION_METHODS,
  type AnnotationToCardParams,
  type AnnotationToCardResult,
  type WebAnnotation,
} from "@tau/shared/browser-companion";
import { KeyedQueue } from "./keyed-queue";
import { pageKeyOf } from "../shared/messages";
import type { KeyValueStore } from "./connection";

interface CachedPage {
  title: string;
  items: WebAnnotation[];
}

const PAGE_PREFIX = "ann:";
const DIRTY_KEY = "ann.dirty";

const annotationSnapshot = ({ id, color, text, note, anchor, createdAt }: WebAnnotation) => ({
  id,
  color,
  text,
  note,
  anchor,
  createdAt,
});

export interface AnnotationRemote {
  isReady(): boolean;
  request<T>(method: string, params: unknown): Promise<T>;
}

export class AnnotationStore {
  constructor(
    private readonly storage: KeyValueStore,
    private readonly remote: AnnotationRemote
  ) {}

  private readonly queue = new KeyedQueue();

  private async dirty(): Promise<string[]> {
    return (await this.storage.get<string[]>(DIRTY_KEY)) ?? [];
  }

  private async setDirty(pageKey: string, isDirty: boolean): Promise<void> {
    await this.queue.run(DIRTY_KEY, async () => {
      const current = new Set(await this.dirty());
      if (isDirty === current.has(pageKey)) return;
      if (isDirty) current.add(pageKey);
      else current.delete(pageKey);
      await this.storage.set(DIRTY_KEY, [...current]);
    });
  }

  async load(url: string): Promise<WebAnnotation[]> {
    const key = pageKeyOf(url);
    return this.queue.run(key, async () => {
      const cached = await this.storage.get<CachedPage>(PAGE_PREFIX + key);
      if (!this.remote.isReady()) return cached?.items ?? [];
      if ((await this.dirty()).includes(key) && cached) {
        try {
          await this.push(key, cached);
        } catch {
          return cached.items;
        }
      }
      try {
        const items = await this.remote.request<WebAnnotation[]>(
          COMPANION_METHODS.annotationsList,
          {
            url: key,
          }
        );
        if (items.length)
          await this.storage.set(PAGE_PREFIX + key, { title: cached?.title ?? "", items });
        else await this.storage.remove(PAGE_PREFIX + key);
        return items;
      } catch {
        return cached?.items ?? [];
      }
    });
  }

  async save(url: string, title: string, items: WebAnnotation[]): Promise<void> {
    const key = pageKeyOf(url);
    await this.queue.run(key, async () => {
      const previous = await this.storage.get<CachedPage>(PAGE_PREFIX + key);
      const cached = new Map(previous?.items.map(item => [item.id, item]));
      const page = {
        title,
        items: items.map(item => {
          const stored = cached.get(item.id);
          const annotation = annotationSnapshot(item);
          if (!stored) return annotation;
          return {
            ...annotation,
            ...(stored.connectionId && { connectionId: stored.connectionId }),
            ...(stored.cardId && {
              cardId: stored.cardId,
              cardIds: stored.cardIds ?? [stored.cardId],
            }),
          };
        }),
      };
      await this.storage.set(PAGE_PREFIX + key, page);
      await this.setDirty(key, true);
      if (this.remote.isReady())
        await this.push(key, page).catch(error =>
          console.warn("标注保留在本机，等待再次同步", error)
        );
    });
  }

  /** 就绪后补发离线期间改过的页 */
  async flush(): Promise<void> {
    for (const key of await this.dirty()) {
      await this.queue.run(key, async () => {
        if (!(await this.dirty()).includes(key)) return;
        const page = await this.storage.get<CachedPage>(PAGE_PREFIX + key);
        if (page)
          await this.push(key, page).catch(error =>
            console.warn("标注保留在本机，等待再次同步", error)
          );
        else await this.setDirty(key, false);
      });
    }
  }

  async toCard(params: AnnotationToCardParams): Promise<AnnotationToCardResult> {
    const key = pageKeyOf(params.url);
    return this.queue.run(key, async () => {
      const page = await this.storage.get<CachedPage>(PAGE_PREFIX + key);
      if (page && (await this.dirty()).includes(key)) await this.push(key, page);
      const connectionId =
        params.connectionId ??
        page?.items.find(item => item.id === params.annotationId)?.connectionId;
      const result = await this.remote.request<AnnotationToCardResult>(
        COMPANION_METHODS.annotationsToCard,
        { ...params, connectionId }
      );
      if (page) {
        const items = page.items.map(item => {
          if (item.id !== params.annotationId) return item;
          const previous = item.connectionId === result.connectionId ? (item.cardIds ?? []) : [];
          return { ...item, ...result, cardIds: [...new Set([result.cardId, ...previous])] };
        });
        await this.storage
          .set(PAGE_PREFIX + key, { ...page, items })
          .catch(error => console.warn("无法缓存已创建的标注卡片", error));
      }
      return result;
    });
  }

  private async push(key: string, page: CachedPage): Promise<void> {
    const result = await this.remote.request<{ connectionId?: string }>(
      COMPANION_METHODS.annotationsSync,
      {
        url: key,
        title: page.title,
        items: page.items.map(annotationSnapshot),
      }
    );
    const connectionId = result?.connectionId;
    if (connectionId && page.items.some(item => item.connectionId !== connectionId)) {
      page.items = page.items.map(item => {
        if (item.connectionId === connectionId) return item;
        return { ...annotationSnapshot(item), connectionId };
      });
      await this.storage.set(PAGE_PREFIX + key, page);
    }
    await this.setDirty(key, false);
  }
}
