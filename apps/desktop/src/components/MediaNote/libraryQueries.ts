import { useQuery } from "@tanstack/react-query";
import { on } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";
import { queryClient } from "@/queryClient";
import { databaseQueryKey } from "@/services/command-context";
import { useMediaNoteCommands } from "./useMediaNoteCommands";
import type {
  MediaNoteEntry,
  MediaNoteListResponse,
  MediaNoteRef,
  MediaProgressResult,
} from "@/types/media-note";

export const MEDIA_NOTES_KEY = "media-notes";

export function invalidateMediaNotes(db?: string) {
  if (db) {
    void queryClient.invalidateQueries({
      predicate: query =>
        query.queryKey[0] === MEDIA_NOTES_KEY &&
        typeof query.queryKey[1] === "string" &&
        query.queryKey[1].replace(/\.db$/, "") === db.replace(/\.db$/, ""),
    });
  } else {
    void queryClient.invalidateQueries({ queryKey: [MEDIA_NOTES_KEY] });
  }
}

let listenerRegistered = false;
export function ensureChangedListener() {
  if (listenerRegistered) return;
  listenerRegistered = true;
  try {
    on(
      "media-note:changed",
      (_event: unknown, payload?: { databaseName?: string; projectsChanged?: boolean }) => {
        invalidateMediaNotes(payload?.databaseName);
        if (
          payload?.projectsChanged &&
          payload.databaseName?.replace(/\.db$/, "") ===
            useSettingStore.getState().setting.database.active.replace(/\.db$/, "")
        )
          void queryClient.invalidateQueries({ queryKey: ["projects"] });
      }
    );
    on(
      "media-note:progress",
      (
        _event: unknown,
        payload: { databaseName: string; connectionId: string; progress: MediaProgressResult }
      ) => {
        const { progress } = payload;
        if (!progress) return;
        const update = (entry: MediaNoteEntry): MediaNoteEntry =>
          entry.kind === progress.kind && entry.id === progress.id
            ? {
                ...entry,
                watchStatus: progress.watchStatus,
                lastPositionMs: progress.lastPositionMs,
                durationMs: progress.durationMs,
                lastOpenTime: progress.lastOpenTime,
              }
            : entry;
        queryClient.setQueriesData<MediaNoteListResponse | MediaNoteEntry | null>(
          {
            predicate: query =>
              query.queryKey[0] === MEDIA_NOTES_KEY &&
              String(query.queryKey[1]).replace(/\.db$/, "") ===
                payload.databaseName.replace(/\.db$/, "") &&
              query.queryKey.some(
                part =>
                  part &&
                  typeof part === "object" &&
                  "connectionId" in part &&
                  part.connectionId === payload.connectionId
              ),
          },
          data =>
            !data
              ? data
              : "items" in data
                ? { ...data, items: data.items.map(update) }
                : update(data)
        );
      }
    );
  } catch {
    // 非 Electron 测试环境忽略 IPC 监听
  }
}

export function useMediaNoteEntry(ref: MediaNoteRef | null) {
  ensureChangedListener();
  const { commands, databaseName: db, connectionId } = useMediaNoteCommands();
  return useQuery<MediaNoteEntry | null>({
    queryKey: databaseQueryKey([MEDIA_NOTES_KEY, db, "detail", ref?.kind, ref?.id], connectionId),
    queryFn: () => (ref ? commands.getMediaNoteEntry(ref) : Promise.resolve(null)),
    enabled: Boolean(db && connectionId && ref && ref.id > 0),
    staleTime: 10_000,
  });
}
