/**
 * 视频笔记 · 右栏「笔记」：通用笔记栏接上视频的笔记条目（video_note_item）、
 * 时间戳与截帧扩展和对应的工具按钮。
 */

import { useProjectVideoI18n } from "./i18n";
import { forwardRef, useMemo } from "react";
import { Camera, Clock3 } from "lucide-react";
import { IconButton, Tooltip } from "@tau/ui";
import {
  createVideoNoteItem,
  deleteVideoNoteItem,
  getVideoNoteItemsByVideoNoteId,
  updateVideoNoteItem,
} from "@/commands";
import type { VideoNoteItem } from "@/types";
import {
  createVideoTimestampExtension,
  insertVideoTimestamp,
} from "@/components/VideoNotePanel/extensions/VideoTimestamp";
import {
  createVideoScreenshotExtension,
  insertVideoScreenshot,
} from "@/components/VideoNotePanel/extensions/VideoScreenshot";
import type { VideoController } from "@/components/VideoNotePanel/VideoController";
import type { VideoRefStamp } from "@/editor-extensions/video-ref/types";
import { useVideoNoteItemUpdates } from "@/features/video-note-share/useNoteSharing";
import {
  MediaNotesStage,
  type MediaNoteItemsApi,
  type MediaNotesStageHandle,
} from "@/components/MediaNote/MediaNotesStage";
import type { NoteMarker } from "@/components/MediaNote/noteMarkers";

const noStamp = (): VideoRefStamp => ({});

const videoNoteItems: MediaNoteItemsApi<VideoNoteItem> = {
  list: getVideoNoteItemsByVideoNoteId,
  create: (videoNoteId, contentId) => createVideoNoteItem({ videoNoteId, contentId, title: "" }),
  rename: (id, title) => updateVideoNoteItem({ id, title }),
  remove: deleteVideoNoteItem,
  useUpdates: useVideoNoteItemUpdates,
};

interface NotesStageProps {
  videoNoteId: number;
  videoController: VideoController;
  /** 新插入的时间戳、截图带上的视频来源 */
  stamp?: () => VideoRefStamp;
  /** 视频名：未命名笔记添加为文章时预填标题 */
  videoTitle?: string;
  noteItemId?: number;
  noteItemRequestId?: string;
  at?: string;
  /** 全部笔记里的时间点变化（按时间升序） */
  onMarkersChange?: (markers: NoteMarker[]) => void;
}

export type NotesStageHandle = MediaNotesStageHandle;

export const NotesStage = forwardRef<NotesStageHandle, NotesStageProps>(function NotesStage(
  {
    videoNoteId,
    videoController,
    stamp = noStamp,
    videoTitle,
    noteItemId,
    noteItemRequestId,
    at,
    onMarkersChange,
  },
  ref
) {
  const { t } = useProjectVideoI18n();
  const extensions = useMemo(
    () => [
      createVideoTimestampExtension(videoController, stamp),
      createVideoScreenshotExtension(videoController, stamp),
    ],
    [videoController, stamp]
  );

  return (
    <MediaNotesStage
      ref={ref}
      media="video"
      ownerId={videoNoteId}
      api={videoNoteItems}
      storageKey={`video-note-active-note-${videoNoteId}`}
      extensions={extensions}
      stamp={stamp}
      mediaTitle={videoTitle}
      noteItemId={noteItemId}
      noteItemRequestId={noteItemRequestId}
      at={at}
      onMarkersChange={onMarkersChange}
      tools={insertAtCursor => (
        <>
          <Tooltip content={t("note.timestampShortcut")} placement="bottom">
            <IconButton
              aria-label={t("note.timestamp")}
              onClick={() =>
                insertAtCursor(editor => insertVideoTimestamp(editor, videoController, stamp()))
              }
            >
              <Clock3 className="size-4" strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t("note.screenshotShortcut")} placement="bottom">
            <IconButton
              aria-label={t("note.screenshot")}
              onClick={() =>
                insertAtCursor(editor => insertVideoScreenshot(editor, videoController, stamp()))
              }
            >
              <Camera className="size-4" strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
        </>
      )}
    />
  );
});
