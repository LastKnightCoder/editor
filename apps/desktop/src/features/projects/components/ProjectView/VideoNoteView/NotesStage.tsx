/**
 * 视频笔记 · 右栏「笔记」：通用笔记栏接上视频的笔记条目（video_note_item）、
 * 时间戳与截帧扩展和对应的工具按钮。
 */

import { useProjectVideoI18n } from "./i18n";
import { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Clock3, FileText } from "lucide-react";
import { Button, IconButton, Tooltip, toast } from "@tau/ui";
import type { EmbeddedWebViewHandle } from "@/components/EmbeddedWebView";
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
import {
  clearShimoBinding,
  readShimoBinding,
  readShimoMode,
  saveShimoBinding,
  saveShimoMode,
  type ShimoMode,
} from "./shimoBinding";
import { ShimoBindingDialog, ShimoNoteBody, type ShimoBindingTarget } from "./ShimoNote";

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
  databaseName: string;
  videoController: VideoController;
  /** 新插入的时间戳、截图带上的视频来源 */
  stamp?: () => VideoRefStamp;
  /** 视频名：未命名笔记添加为文章时预填标题 */
  videoTitle?: string;
  noteItemId?: number;
  /** 全部笔记里的时间点变化（按时间升序） */
  onMarkersChange?: (markers: NoteMarker[]) => void;
}

export type NotesStageHandle = MediaNotesStageHandle;

export const NotesStage = forwardRef<NotesStageHandle, NotesStageProps>(function NotesStage(
  {
    videoNoteId,
    databaseName,
    videoController,
    stamp = noStamp,
    videoTitle,
    noteItemId,
    onMarkersChange,
  },
  ref
) {
  const { t } = useProjectVideoI18n();
  const [, setBindingRevision] = useState(0);
  const [bindingDialog, setBindingDialog] = useState<ShimoBindingTarget | null>(null);
  const shimoWebviewRef = useRef<EmbeddedWebViewHandle>(null);
  useEffect(() => setBindingDialog(null), [databaseName]);
  const extensions = useMemo(
    () => [
      createVideoTimestampExtension(videoController, stamp),
      createVideoScreenshotExtension(videoController, stamp),
    ],
    [videoController, stamp]
  );

  const setMode = (itemId: number, mode: ShimoMode) => {
    try {
      saveShimoMode(databaseName, itemId, mode);
      setBindingRevision(value => value + 1);
    } catch {
      toast.error(t("shimo.saveFailed"));
    }
  };

  const unbind = (itemId: number) => {
    clearShimoBinding(databaseName, itemId);
    setBindingRevision(value => value + 1);
  };

  return (
    <>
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
        onMarkersChange={onMarkersChange}
        renderBody={({ active, nativeBody }) => {
          const url = readShimoBinding(databaseName, active.id);
          const mode =
            url && readShimoMode(databaseName, active.id) === "external" ? "external" : "native";
          return {
            mode,
            focus: () => shimoWebviewRef.current?.focus(),
            content: (
              <>
                <div style={{ display: mode === "external" ? "none" : "contents" }}>
                  {nativeBody}
                </div>
                {mode === "external" && url && (
                  <ShimoNoteBody
                    key={`shimo-${active.id}-${url}`}
                    url={url}
                    webviewRef={shimoWebviewRef}
                    onUnavailable={() => setMode(active.id, "native")}
                  />
                )}
              </>
            ),
          };
        }}
        tools={(insertAtCursor, { active, mode }) => {
          const url = readShimoBinding(databaseName, active.id);
          return (
            <>
              {mode === "native" && (
                <>
                  <Tooltip content={t("note.timestampShortcut")} placement="bottom">
                    <IconButton
                      aria-label={t("note.timestamp")}
                      onClick={() =>
                        insertAtCursor(editor =>
                          insertVideoTimestamp(editor, videoController, stamp())
                        )
                      }
                    >
                      <Clock3 className="size-4" strokeWidth={1.75} />
                    </IconButton>
                  </Tooltip>
                  <Tooltip content={t("note.screenshotShortcut")} placement="bottom">
                    <IconButton
                      aria-label={t("note.screenshot")}
                      onClick={() =>
                        insertAtCursor(editor =>
                          insertVideoScreenshot(editor, videoController, stamp())
                        )
                      }
                    >
                      <Camera className="size-4" strokeWidth={1.75} />
                    </IconButton>
                  </Tooltip>
                </>
              )}
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant={mode === "native" ? "secondary" : "ghost"}
                  aria-pressed={mode === "native"}
                  onClick={() => setMode(active.id, "native")}
                >
                  {t("shimo.native")}
                </Button>
                <Button
                  size="sm"
                  variant={mode === "external" ? "secondary" : "ghost"}
                  aria-pressed={mode === "external"}
                  onClick={() => {
                    if (url) setMode(active.id, "external");
                    else setBindingDialog({ itemId: active.id, url });
                  }}
                >
                  {t("shimo.external")}
                </Button>
                {url && (
                  <Tooltip content={t("shimo.change")} placement="bottom">
                    <IconButton
                      aria-label={t("shimo.change")}
                      onClick={() => setBindingDialog({ itemId: active.id, url })}
                    >
                      <FileText className="size-4" strokeWidth={1.75} />
                    </IconButton>
                  </Tooltip>
                )}
              </div>
            </>
          );
        }}
      />
      {bindingDialog && (
        <ShimoBindingDialog
          target={bindingDialog}
          onClose={() => setBindingDialog(null)}
          onSave={(itemId, url) => {
            saveShimoBinding(databaseName, itemId, url);
            saveShimoMode(databaseName, itemId, "external");
            setBindingRevision(value => value + 1);
          }}
          onUnbind={unbind}
        />
      )}
    </>
  );
});
