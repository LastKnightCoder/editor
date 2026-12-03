/**
 * 浏览器本机存储 URL 归一化一次性幂等迁移：
 * 扫描 ann: / note: / note-pending: / notes-saved: / note-meta: 与 ann.dirty，
 * 将含追踪参数或未排序查询参数的旧页面键安全合并到规范化页面键，避免升级后高亮与草稿失联。
 */
import type { WebAnnotation } from "@tau/shared/browser-companion";
import { pageKeyOf } from "../shared/messages";
import {
  URL_MIGRATION_KEY,
  type NoteMeta,
  type PendingExcerpt,
  type SavedNote,
  type UrlMigrationState,
} from "../shared/note-storage";

export interface LocalStorageAreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface CachedAnnotations {
  title?: string;
  items?: WebAnnotation[];
}

const DIRTY_KEY = "ann.dirty";
const MAX_SAVED_NOTES = 20;

const hasDraftContent = (draft: unknown): boolean => {
  if (typeof draft === "string") return draft.trim().length > 0;
  if (!Array.isArray(draft) || draft.length === 0) return false;
  return JSON.stringify(draft).includes('"text"')
    ? draft.some(node => {
        const text = JSON.stringify(node);
        return !/"type":"paragraph","children":\[\{"text":""\}\]/.test(text);
      })
    : true;
};

const mergeAnnotations = (
  target: CachedAnnotations | undefined,
  source: CachedAnnotations
): CachedAnnotations => {
  const byId = new Map<string, WebAnnotation>();
  for (const item of target?.items ?? []) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of source.items ?? []) {
    if (!item?.id) continue;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
      continue;
    }
    const pickSource =
      (!prev.note.trim() && Boolean(item.note.trim())) || item.createdAt > prev.createdAt;
    byId.set(item.id, pickSource ? { ...prev, ...item } : prev);
  }
  return {
    title: target?.title || source.title || "",
    items: [...byId.values()],
  };
};

const mergePending = (
  target: PendingExcerpt[] | undefined,
  source: PendingExcerpt[]
): PendingExcerpt[] => {
  const result = [...(target ?? [])];
  const seenIds = new Set(
    result
      .filter(
        (item): item is { id: string; markdown: string } => typeof item === "object" && !!item?.id
      )
      .map(item => item.id)
  );
  for (const item of source) {
    if (typeof item === "object" && item?.id) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
    }
    result.push(item);
  }
  return result;
};

const mergeSavedNotes = (target: SavedNote[] | undefined, source: SavedNote[]): SavedNote[] => {
  const byCard = new Map<number, SavedNote>();
  for (const item of [...(target ?? []), ...source]) {
    if (!item || typeof item.cardId !== "number") continue;
    const prev = byCard.get(item.cardId);
    if (!prev) {
      byCard.set(item.cardId, item);
      continue;
    }
    byCard.set(item.cardId, {
      ...prev,
      ...item,
      preview: prev.preview || item.preview,
      tags: prev.tags?.length ? prev.tags : item.tags,
      isTop: prev.isTop ?? item.isTop,
      savedAt: Math.max(prev.savedAt ?? 0, item.savedAt ?? 0),
    });
  }
  return [...byCard.values()]
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
    .slice(0, MAX_SAVED_NOTES);
};

const mergeMeta = (target: NoteMeta | undefined, source: NoteMeta): NoteMeta => {
  const tags = [...new Set([...(target?.draftTags ?? []), ...(source.draftTags ?? [])])];
  const draftIsTop = Boolean(target?.draftIsTop || source.draftIsTop);
  return {
    title: target?.title || source.title || "",
    updatedAt: Math.max(target?.updatedAt ?? 0, source.updatedAt ?? 0),
    ...(tags.length ? { draftTags: tags } : {}),
    ...(draftIsTop ? { draftIsTop: true } : {}),
  };
};

/** 一次性幂等迁移 chrome.storage.local 中所有旧页面键 */
export async function migrateStorageUrls(
  storage: LocalStorageAreaLike
): Promise<UrlMigrationState> {
  const markerWrap = await storage.get(URL_MIGRATION_KEY);
  const existing = markerWrap[URL_MIGRATION_KEY] as UrlMigrationState | undefined;
  if (existing && typeof existing.migratedAt === "number") return existing;

  const snapshot = await storage.get(null);
  const working: Record<string, unknown> = { ...snapshot };
  const toSet: Record<string, unknown> = {};
  const toRemove = new Set<string>();
  const mergedOldUrls = new Set<string>();

  const metaUpdatedAt = (url: string): number =>
    (snapshot[`note-meta:${url}`] as NoteMeta | undefined)?.updatedAt ?? 0;

  for (const [key, value] of Object.entries(snapshot)) {
    if (key.startsWith("ann:")) {
      const oldUrl = key.slice(4);
      const nextUrl = pageKeyOf(oldUrl);
      if (nextUrl === oldUrl) continue;
      const nextKey = `ann:${nextUrl}`;
      const merged = mergeAnnotations(
        working[nextKey] as CachedAnnotations | undefined,
        (value ?? {}) as CachedAnnotations
      );
      working[nextKey] = merged;
      toSet[nextKey] = merged;
      toRemove.add(key);
      mergedOldUrls.add(oldUrl);
    } else if (key.startsWith("note:")) {
      const oldUrl = key.slice(5);
      const nextUrl = pageKeyOf(oldUrl);
      if (nextUrl === oldUrl) continue;
      const nextKey = `note:${nextUrl}`;
      const targetDraft = working[nextKey];
      const shouldReplace =
        !hasDraftContent(targetDraft) ||
        (hasDraftContent(value) && metaUpdatedAt(oldUrl) > metaUpdatedAt(nextUrl));
      if (shouldReplace) {
        working[nextKey] = value;
        toSet[nextKey] = value;
      }
      toRemove.add(key);
      mergedOldUrls.add(oldUrl);
    } else if (key.startsWith("note-pending:")) {
      const oldUrl = key.slice(13);
      const nextUrl = pageKeyOf(oldUrl);
      if (nextUrl === oldUrl) continue;
      const nextKey = `note-pending:${nextUrl}`;
      if (Array.isArray(value) && value.length) {
        const merged = mergePending(
          working[nextKey] as PendingExcerpt[] | undefined,
          value as PendingExcerpt[]
        );
        working[nextKey] = merged;
        toSet[nextKey] = merged;
      }
      toRemove.add(key);
      mergedOldUrls.add(oldUrl);
    } else if (key.startsWith("notes-saved:")) {
      const oldUrl = key.slice(12);
      const nextUrl = pageKeyOf(oldUrl);
      if (nextUrl === oldUrl) continue;
      const nextKey = `notes-saved:${nextUrl}`;
      if (Array.isArray(value) && value.length) {
        const merged = mergeSavedNotes(
          working[nextKey] as SavedNote[] | undefined,
          value as SavedNote[]
        );
        working[nextKey] = merged;
        toSet[nextKey] = merged;
      }
      toRemove.add(key);
      mergedOldUrls.add(oldUrl);
    } else if (key.startsWith("note-meta:")) {
      const oldUrl = key.slice(10);
      const nextUrl = pageKeyOf(oldUrl);
      if (nextUrl === oldUrl) continue;
      const nextKey = `note-meta:${nextUrl}`;
      if (value && typeof value === "object") {
        const merged = mergeMeta(working[nextKey] as NoteMeta | undefined, value as NoteMeta);
        working[nextKey] = merged;
        toSet[nextKey] = merged;
      }
      toRemove.add(key);
      mergedOldUrls.add(oldUrl);
    }
  }

  const dirty = snapshot[DIRTY_KEY];
  if (Array.isArray(dirty)) {
    const nextDirty = [
      ...new Set(dirty.filter((k): k is string => typeof k === "string").map(pageKeyOf)),
    ];
    if (
      nextDirty.length !== dirty.length ||
      nextDirty.some((item, index) => item !== dirty[index])
    ) {
      toSet[DIRTY_KEY] = nextDirty;
    }
  }

  const state: UrlMigrationState = {
    migratedAt: Date.now(),
    mergedPages: mergedOldUrls.size,
  };
  toSet[URL_MIGRATION_KEY] = state;

  await storage.set(toSet);
  if (toRemove.size > 0) {
    await storage.remove([...toRemove]);
  }
  return state;
}
