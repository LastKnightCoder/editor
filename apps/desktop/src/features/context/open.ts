/**
 * 打开脉络条目：正文实体走 openEntity，外部材料走 openMaterialTarget，其余（对话、Notebook、闪卡卡组、
 * 白板、待办、问题）打开各自的页面。
 */

import { openEntity } from "@/services/open-content";
import { openMaterialTarget } from "@/services/open-material";
import { openPage } from "@/services/page-navigation";
import type { ContextOpenTarget } from "@/types/entity-context";
import { serializeEntityLocation } from "@/entity/locate";
import { getVideoSourceReference } from "@/commands/video-source";
import { openVideoPage } from "@/editor-extensions/video-ref/openVideoPage";
import { queueRowOpenIntent } from "@/features/shared/database/rowOpenIntent";
import { getDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";

function queueDatabaseRowOpen(tableId: number, rowId: string, target: string) {
  const databaseName = useSettingStore.getState().setting.database.active;
  const connectionId = getDatabaseConnection(databaseName)?.connectionId ?? "";
  queueRowOpenIntent(`${databaseName}:${connectionId}`, tableId, rowId, target);
}

export async function openContextTarget(target: ContextOpenTarget): Promise<void> {
  if (
    (target.page === "project-detail" || target.page === "whiteboard-detail") &&
    target.videoNoteId !== undefined
  ) {
    return openVideoPage(
      await getVideoSourceReference(target.videoNoteId),
      undefined,
      undefined,
      target.videoNoteItemId
    );
  }
  switch (target.page) {
    case "audio-note-detail":
      return openPage("audio-note-detail", {
        id: target.id,
        audioNoteItemId: target.audioNoteItemId,
      });
    case "pdf-detail":
      return openPage("pdf-detail", { pdfId: target.pdfId });
    case "ebook-detail":
      return openPage("ebook-detail", {
        bookId: target.bookId,
        ...(target.annotation ? { annotation: target.annotation } : {}),
      });
    case "entity":
      return target.at || target.compose
        ? openEntity(target.ref, {
            ...(target.at ? { at: target.at } : {}),
            ...(target.compose ? { compose: true } : {}),
          })
        : openEntity(target.ref);
    case "chat":
      return openPage("chat", { id: target.id });
    case "vibe-learning-detail":
      return openPage("vibe-learning-detail", { id: target.id });
    case "review":
      return openPage("review", { deckId: target.deckId });
    case "whiteboard-detail":
      return openPage("whiteboard-detail", {
        id: target.id,
        ...(target.pageId !== undefined ? { page: target.pageId } : {}),
        ...(target.videoElementId ? { videoElementId: target.videoElementId } : {}),
        ...(target.videoNoteItemId !== undefined
          ? { videoNoteItemId: target.videoNoteItemId }
          : {}),
      });
    case "database-detail":
      queueDatabaseRowOpen(target.tableId, target.rowId, `database:${target.id}`);
      return openPage("database-detail", { id: target.id });
    case "project-detail":
      if (target.tableId && target.rowId && target.itemId !== undefined) {
        queueDatabaseRowOpen(target.tableId, target.rowId, `project-table:${target.itemId}`);
      }
      return openPage("project-detail", {
        id: target.id,
        itemId: target.itemId,
        ...(target.videoNoteItemId !== undefined
          ? { videoNoteItemId: target.videoNoteItemId }
          : {}),
        ...(target.audioNoteItemId !== undefined
          ? { audioNoteItemId: target.audioNoteItemId }
          : {}),
      });
    case "diary":
      return openPage("diary", {
        date: target.date,
        moment: String(target.momentId),
        ...(target.at ? { at: serializeEntityLocation(target.at) } : {}),
      });
    case "todos":
      return openPage("todos", { selectedId: target.selectedId });
    case "material":
      return openMaterialTarget(target.target);
  }
}
