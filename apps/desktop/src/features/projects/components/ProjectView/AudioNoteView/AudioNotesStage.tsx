/**
 * 音频笔记 · 右栏「笔记」：通用笔记栏接上音频的笔记条目（audio_note_entries），
 * 工具为时间戳、书签（只标时间点）与摘当前句（把正在播放的转录句摘成引用块）。
 */

import { useProjectAudioI18n } from "./i18n";
import { projectAudioT } from "./binding";
import { forwardRef, useMemo } from "react";
import { Bookmark, Clock3, Quote } from "lucide-react";
import { Editor, Path, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import { defineExtension } from "@tau/editor";
import { IconButton, Tooltip, toast } from "@tau/ui";
import {
  createAudioNoteItem,
  deleteAudioNoteItem,
  getAudioNoteItemsByAudioNoteId,
  updateAudioNoteItem,
} from "@/commands";
import type { AudioNoteItem, TranscriptSegment } from "@/types";
import {
  createVideoTimestampExtension,
  insertTranscriptQuote,
  insertVideoTimestamp,
} from "@/components/VideoNotePanel/extensions/VideoTimestamp";
import {
  ensureVideoNoteSelection,
  reportVideoNoteInsertionError,
} from "@/components/VideoNotePanel/extensions/insertion";
import type { MediaController } from "@/components/VideoNotePanel/VideoController";
import type { VideoRefStamp } from "@/editor-extensions/video-ref/types";
import { useAudioNoteItemUpdates } from "@/features/video-note-share/useNoteSharing";
import {
  MediaNotesStage,
  type MediaNoteItemsApi,
  type MediaNotesStageHandle,
} from "@/components/MediaNote/MediaNotesStage";
import type { NoteMarker } from "@/components/MediaNote/noteMarkers";

const audioNoteItems: MediaNoteItemsApi<AudioNoteItem> = {
  list: getAudioNoteItemsByAudioNoteId,
  create: (audioNoteId, contentId) => createAudioNoteItem({ audioNoteId, contentId, title: "" }),
  rename: (id, title) => updateAudioNoteItem({ id, title }),
  remove: deleteAudioNoteItem,
  useUpdates: useAudioNoteItemUpdates,
};

/** 书签单独成段：只有时间，不跟文字 */
function insertBookmark(editor: Editor, time: number, stamp: VideoRefStamp) {
  ensureVideoNoteSelection(editor);
  const blockPath = (editor.selection?.anchor.path ?? Editor.end(editor, []).path).slice(0, 1);
  const at = Path.next(blockPath);
  Transforms.insertNodes(
    editor,
    {
      type: "paragraph",
      children: [
        { type: "formatted", text: "" },
        {
          type: "video-timestamp",
          variant: "bookmark",
          time,
          ...stamp,
          children: [{ type: "formatted", text: "" }],
        },
        { type: "formatted", text: "" },
      ],
    } as never,
    { at }
  );
  Transforms.select(editor, Editor.end(editor, at));
  ReactEditor.focus(editor);
}

function quoteCurrent(
  editor: Editor,
  segment: TranscriptSegment | null,
  stamp: VideoRefStamp,
  quoteText: (segment: TranscriptSegment) => string
) {
  if (!segment) {
    toast.info(projectAudioT("note.noCurrentSentence"));
    return;
  }
  insertTranscriptQuote(editor, quoteText(segment), segment.start / 1000, stamp);
}

interface AudioNotesStageProps {
  audioNoteId: number;
  controller: MediaController;
  /** 正在播放的转录句；没有转录时为 null */
  currentSegment: () => TranscriptSegment | null;
  /** 摘录写进笔记的文字（带说话人名） */
  quoteText: (segment: TranscriptSegment) => string;
  stamp: () => VideoRefStamp;
  audioTitle?: string;
  noteItemId?: number;
  noteItemRequestId?: string;
  at?: string;
  onMarkersChange?: (markers: NoteMarker[]) => void;
}

export type AudioNotesStageHandle = MediaNotesStageHandle;

export const AudioNotesStage = forwardRef<AudioNotesStageHandle, AudioNotesStageProps>(
  function AudioNotesStage(
    {
      audioNoteId,
      controller,
      currentSegment,
      quoteText,
      stamp,
      audioTitle,
      noteItemId,
      noteItemRequestId,
      at,
      onMarkersChange,
    },
    ref
  ) {
    const { t } = useProjectAudioI18n();
    const extensions = useMemo(
      () => [
        createVideoTimestampExtension(controller, stamp),
        defineExtension({
          id: "host.audio-note.insert",
          commands: [
            {
              id: "host.audio-note.bookmark",
              get title() {
                return projectAudioT("command.bookmark");
              },
              run: editor => {
                try {
                  insertBookmark(editor, controller.getCurrentTime(), stamp());
                } catch (error) {
                  reportVideoNoteInsertionError(error);
                }
              },
            },
            {
              id: "host.audio-note.quote-current",
              get title() {
                return projectAudioT("command.quoteCurrent");
              },
              run: editor => {
                try {
                  quoteCurrent(editor, currentSegment(), stamp(), quoteText);
                } catch (error) {
                  reportVideoNoteInsertionError(error);
                }
              },
            },
          ],
          hotkeys: [
            { key: "mod+shift+b", command: "host.audio-note.bookmark" },
            { key: "mod+shift+u", command: "host.audio-note.quote-current" },
          ],
        }),
      ],
      [controller, currentSegment, quoteText, stamp]
    );

    return (
      <MediaNotesStage
        ref={ref}
        media="audio"
        ownerId={audioNoteId}
        api={audioNoteItems}
        storageKey={`audio-note-active-note-${audioNoteId}`}
        extensions={extensions}
        stamp={stamp}
        mediaTitle={audioTitle}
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
                  insertAtCursor(editor => insertVideoTimestamp(editor, controller, stamp()))
                }
              >
                <Clock3 className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
            <Tooltip content={t("note.bookmarkShortcut")} placement="bottom">
              <IconButton
                aria-label={t("note.bookmark")}
                onClick={() =>
                  insertAtCursor(editor =>
                    insertBookmark(editor, controller.getCurrentTime(), stamp())
                  )
                }
              >
                <Bookmark className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
            <Tooltip content={t("note.quoteCurrentShortcut")} placement="bottom">
              <IconButton
                aria-label={t("note.quoteCurrent")}
                onClick={() =>
                  insertAtCursor(editor =>
                    quoteCurrent(editor, currentSegment(), stamp(), quoteText)
                  )
                }
              >
                <Quote className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          </>
        )}
      />
    );
  }
);
