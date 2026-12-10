/** 音视频笔记库数据层：React Query 缓存 + media-note:changed 跨窗口失效 + 草稿标签状态 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import { databaseQueryKey } from "@/services/command-context";
import type {
  MediaCreatePayload,
  MediaFolderScanEntry,
  MediaNoteBatchUpdate,
  MediaNoteListResponse,
  MediaNoteMetaPatch,
  MediaNoteRef,
} from "@/types/media-note";
import { normalizeTags } from "@/utils/tags";
import { buildMediaTagTree, collectAllMediaTags, type MediaTagNode } from "./model";

import {
  ensureChangedListener,
  invalidateMediaNotes,
  MEDIA_NOTES_KEY,
} from "@/components/MediaNote/libraryQueries";
const EMPTY_RESPONSE: MediaNoteListResponse = { items: [], projects: [] };

interface DraftTagStore {
  drafts: Record<string, string[]>;
  addDraft: (scope: string, tag: string) => void;
  removeDraft: (scope: string, tag: string) => void;
  renameDraft: (scope: string, from: string, to: string) => void;
}
const EMPTY_TAGS: string[] = [];
export const useMediaDraftTagsStore = create<DraftTagStore>(set => ({
  drafts: {},
  addDraft: (scope, tag) =>
    set(state => ({
      drafts: {
        ...state.drafts,
        [scope]: normalizeTags([...(state.drafts[scope] ?? []), tag], { hierarchical: true }),
      },
    })),
  removeDraft: (scope, tag) =>
    set(state => ({
      drafts: {
        ...state.drafts,
        [scope]: (state.drafts[scope] ?? []).filter(
          value => value !== tag && !value.startsWith(`${tag}/`)
        ),
      },
    })),
  renameDraft: (scope, from, to) =>
    set(state => ({
      drafts: {
        ...state.drafts,
        [scope]: normalizeTags(
          (state.drafts[scope] ?? []).map(tag =>
            tag === from ? to : tag.startsWith(`${from}/`) ? to + tag.slice(from.length) : tag
          ),
          { hierarchical: true }
        ),
      },
    })),
}));
const draftScope = (database: string, connection?: string) =>
  `${database.replace(/\.db$/, "")}:${connection ?? ""}`;

export function useMediaNoteLibrary() {
  ensureChangedListener();
  const { commands, databaseName: db, connectionId } = useMediaNoteCommands();
  const query = useQuery<MediaNoteListResponse>({
    queryKey: databaseQueryKey([MEDIA_NOTES_KEY, db, "list"], connectionId),
    queryFn: () => commands.listMediaNotes(),
    enabled: Boolean(db && connectionId),
    staleTime: 15_000,
  });
  return {
    items: query.data?.items ?? EMPTY_RESPONSE.items,
    projects: query.data?.projects ?? EMPTY_RESPONSE.projects,
    isLoading: query.isLoading,
    refetch: query.refetch,
  };
}

export function useMediaNoteTagTree(): {
  tree: MediaTagNode[];
  allTags: string[];
  hasItems: boolean;
} {
  const { items } = useMediaNoteLibrary();
  const { databaseName, connectionId } = useMediaNoteCommands();
  const scope = draftScope(databaseName, connectionId);
  const drafts = useMediaDraftTagsStore(s => s.drafts[scope] ?? EMPTY_TAGS);
  const tree = useMemo(() => buildMediaTagTree(items, drafts), [items, drafts]);
  const allTags = useMemo(() => collectAllMediaTags(items, drafts), [items, drafts]);
  return { tree, allTags, hasItems: items.length > 0 };
}

export function useMediaNoteTagMutations() {
  const { commands, databaseName: db, connectionId } = useMediaNoteCommands();
  const scope = draftScope(db, connectionId);
  const renameDraft = useMediaDraftTagsStore(s => s.renameDraft);
  const removeDraft = useMediaDraftTagsStore(s => s.removeDraft);
  const addDraft = useMediaDraftTagsStore(s => s.addDraft);

  return useMemo(
    () => ({
      addDraft: (tag: string) => addDraft(scope, tag),
      rename: async (from: string, to: string) => {
        await commands.renameMediaNoteTag(from, to);
        renameDraft(scope, from, to);
        invalidateMediaNotes(db);
      },
      remove: async (tag: string) => {
        await commands.deleteMediaNoteTag(tag);
        removeDraft(scope, tag);
        invalidateMediaNotes(db);
      },
    }),
    [db, commands, scope, addDraft, renameDraft, removeDraft]
  );
}

export function useMediaNoteMutations() {
  const { commands, databaseName: db, isCurrent } = useMediaNoteCommands();

  return useMemo(
    () => ({
      isCurrent,
      commands,
      invalidate: () => invalidateMediaNotes(db),
      patchMeta: async (ref: MediaNoteRef, patch: MediaNoteMetaPatch) => {
        const res = await commands.patchMediaNoteMeta(ref, patch);
        invalidateMediaNotes(db);
        return res;
      },
      batchUpdate: async (request: MediaNoteBatchUpdate) => {
        const res = await commands.batchUpdateMediaNotes(request);
        invalidateMediaNotes(db);
        return res;
      },
      deleteBatch: async (refs: MediaNoteRef[]) => {
        const res = await commands.deleteMediaNoteBatch(refs);
        invalidateMediaNotes(db);
        return res;
      },
      linkToProject: async (refs: MediaNoteRef[], projectId: number) => {
        const res = await commands.linkMediaNotesToProject(refs, projectId);
        invalidateMediaNotes(db);
        return res;
      },
      relinkLocal: async (ref: MediaNoteRef, filePath: string) => {
        const res = await commands.relinkMediaNoteLocal(ref, filePath);
        invalidateMediaNotes(db);
        return res;
      },
      createItem: async (payload: MediaCreatePayload) => {
        const res = await commands.createMediaNoteItem(payload);
        invalidateMediaNotes(db);
        return res;
      },
      importFolderItems: async (
        items: MediaFolderScanEntry[],
        mapSubdirs: boolean,
        extraTags?: string[]
      ) => {
        const res = await commands.importMediaNoteFolderItems(items, mapSubdirs, extraTags);
        invalidateMediaNotes(db);
        return res;
      },
    }),
    [db, commands, isCurrent]
  );
}
