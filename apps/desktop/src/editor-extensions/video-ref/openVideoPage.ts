import { toast } from "@tau/ui";
import { getVideoSourceStatus } from "@/commands/video-source";
import { openPage } from "@/services/page-navigation";
import type { VideoSourceRef } from "@/types/video-source";
import { videoRefTranslator } from "./i18n";
import { requestSeekOnOpen, requestVideoNoteOpen } from "./locator";
import { isMainWindow } from "@/utils/window-role";
import { requestOpenVideoInMainWindow } from "@/services/main-window-requests";
import useSettingStore from "@/stores/useSettingStore";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";

/** 去视频所在的页面并定位：项目里的视频进项目视频页，只在白板里的打开白板 */
export async function openVideoPage(
  source: VideoSourceRef,
  time?: number,
  contentId?: number,
  requestedNoteId?: number
) {
  if (!isMainWindow())
    return requestOpenVideoInMainWindow(source, time, contentId, requestedNoteId);
  const database = useSettingStore.getState().setting.database.active;
  const connectionId = getDatabaseConnection(database)?.connectionId;
  const command = bindDatabaseCommands(
    { getVideoSourceStatus },
    { databaseName: database, connectionId }
  );
  const [status] = await command.getVideoSourceStatus([source]);
  if (
    database !== useSettingStore.getState().setting.database.active ||
    connectionId !== getDatabaseConnection(database)?.connectionId
  )
    return;
  if (status?.state !== "available") {
    toast.info(videoRefTranslator.t("status.deleted"));
    return;
  }
  const noteId = status.notes?.find(note =>
    requestedNoteId !== undefined ? note.id === requestedNoteId : note.contentId === contentId
  )?.id;
  requestSeekOnOpen(source, time, noteId);
  const { place } = status;
  if (!place) {
    if (status.media === "audio") {
      await openPage("audio-note-detail", {
        id: status.videoNoteId,
        audioNoteItemId: noteId,
        title: status.title,
      });
    } else {
      await openPage("video-note-detail", {
        id: status.videoNoteId,
        videoNoteItemId: noteId,
        title: status.title,
      });
    }
    return;
  }
  if (place.kind === "project")
    await openPage("project-detail", {
      id: place.projectId,
      itemId: place.itemId,
      ...(status.media === "audio" ? { audioNoteItemId: noteId } : { videoNoteItemId: noteId }),
    });
  else {
    if (place.elementId) requestVideoNoteOpen(place.elementId);
    await openPage("whiteboard-detail", {
      id: place.boardId,
      page: place.pageId,
      videoElementId: place.elementId,
      videoNoteItemId: noteId,
    });
  }
}
