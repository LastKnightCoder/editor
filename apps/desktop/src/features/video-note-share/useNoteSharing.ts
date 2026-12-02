/**
 * 一篇视频笔记在别处的使用：已经挂成的卡片、文章、项目文档，以及「添加为…」动作。
 * 添加只建入口、共用同一份正文（ref_count +1），不复制；完成后留在视频页，提示里给「打开」。
 */

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "@tau/ui";
import { buildArticleFromContent } from "@/commands/article";
import { buildCardFromContent } from "@/commands/card";
import { getVideoNoteSharing } from "@/commands/video-source";
import { getVideoNoteItemById } from "@/commands/video-note-item";
import type { VideoNoteItem } from "@/types";
import { on, off } from "@/electron";
import type { EntityRef } from "@/entity/ref";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import { queryClient } from "@/queryClient";
import { openEntity } from "@/services/open-content";
import useSettingStore from "@/stores/useSettingStore";
import type { VideoNoteSharing } from "@/types/video-source";
import { videoNoteShareTranslator } from "./i18n";

const databaseId = (database: string) => database.replace(/\.db$/, "");

const sharingKey = (database: string, contentId: number) =>
  ["video-note-sharing", databaseId(database), contentId] as const;

export function useVideoNoteItemUpdates(
  videoNoteId: number,
  update: (item: VideoNoteItem) => void
) {
  const database = useSettingStore(state => state.setting.database.active);
  const callback = useRef(update);
  callback.current = update;
  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    const pending = new Map<number, number>();
    const handleUpdate = async (
      _event: unknown,
      payload: { databaseName: string; videoNoteItemId: number }
    ) => {
      if (databaseId(payload.databaseName) !== databaseId(database)) return;
      const ticket = ++sequence;
      pending.set(payload.videoNoteItemId, ticket);
      try {
        const item = await getVideoNoteItemById(payload.videoNoteItemId);
        if (
          !disposed &&
          pending.get(payload.videoNoteItemId) === ticket &&
          item?.videoNoteId === videoNoteId
        )
          callback.current(item);
      } catch (error) {
        if (!disposed) console.error("[video-note] 回读笔记标题失败", error);
      } finally {
        if (pending.get(payload.videoNoteItemId) === ticket)
          pending.delete(payload.videoNoteItemId);
      }
    };
    on("video-note-item:updated", handleUpdate);
    return () => {
      disposed = true;
      pending.clear();
      off("video-note-item:updated", handleUpdate);
    };
  }, [database, videoNoteId]);
}

on("entity-context:changed", (_event, { databaseName }: { databaseName: string }) => {
  void queryClient.invalidateQueries({
    queryKey: ["video-note-sharing", databaseId(databaseName)],
  });
  void queryClient.invalidateQueries({
    queryKey: ["video-delete-impact", databaseId(databaseName)],
  });
});

export function useNoteSharing(contentId: number | undefined) {
  const database = useSettingStore(state => state.setting.database.active);
  const connected = useDatabaseConnected();
  return useQuery({
    queryKey: sharingKey(database, contentId ?? 0),
    queryFn: () => getVideoNoteSharing(contentId!),
    enabled: connected && !!contentId,
    staleTime: 30_000,
  });
}

export function refreshNoteSharing(contentId: number) {
  const database = useSettingStore.getState().setting.database.active;
  return queryClient.invalidateQueries({ queryKey: sharingKey(database, contentId) });
}

export function openHolder(ref: EntityRef) {
  void openEntity(ref).catch(error =>
    toast.error(error instanceof Error ? error.message : videoNoteShareTranslator.t("error.open"))
  );
}

const announce = (message: string, ref: EntityRef) =>
  toast.success(message, {
    action: { label: videoNoteShareTranslator.t("toast.open"), onClick: () => openHolder(ref) },
  });

export async function addNoteAsCard(contentId: number) {
  const t = videoNoteShareTranslator.t;
  try {
    const card = await buildCardFromContent(contentId);
    await refreshNoteSharing(contentId);
    announce(t("toast.card"), { kind: "card", id: card.id });
  } catch (error) {
    console.error("Failed to add video note as card:", error);
    toast.error(t("error.add"));
  }
}

export async function addNoteAsArticle(contentId: number, title: string) {
  const t = videoNoteShareTranslator.t;
  try {
    const article = await buildArticleFromContent(contentId, title);
    await refreshNoteSharing(contentId);
    announce(t("toast.article", { title }), { kind: "article", id: article.id });
  } catch (error) {
    console.error("Failed to add video note as article:", error);
    toast.error(t("error.add"));
  }
}

/** 删除笔记前的提示：其他入口仍持有正文时说明会保留 */
export function sharedHoldersText(sharing: VideoNoteSharing | undefined) {
  const t = videoNoteShareTranslator.t;
  const holders = sharing?.holders ?? [];
  if (!holders.length) return null;
  const names = holders
    .map(holder =>
      holder.ref.kind === "card"
        ? t("holder.card")
        : holder.ref.kind === "article"
          ? t("holder.article", { title: holder.title })
          : t("holder.project", { title: holder.title })
    )
    .join(t("holder.join"));
  return t("delete.shared", { names });
}
