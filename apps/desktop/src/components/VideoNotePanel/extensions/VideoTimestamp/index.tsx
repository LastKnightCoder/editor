import { videoSurfaceT } from "@/services/video-surface.binding";
import { Editor, Node, Path, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import { defineExtension, type EditorCommand } from "@tau/editor";
import { createParagraph } from "@tau/editor/api/paragraph";
import { ensureVideoNoteSelection, reportVideoNoteInsertionError } from "../insertion";
import type { MediaController } from "../../VideoController";
import type { VideoRefStamp, VideoTimestampElement } from "@/editor-extensions/video-ref/types";

export type { VideoTimestampElement } from "@/editor-extensions/video-ref/types";
export { formatTimestamp } from "@/editor-extensions/video-ref/types";

const createTimestampElement = async (
  videoController: MediaController,
  stamp: VideoRefStamp
): Promise<VideoTimestampElement> => {
  const time = videoController.getCurrentTime();
  const previewUrl = await videoController.captureVideoFrame();

  return {
    type: "video-timestamp",
    time,
    ...(previewUrl ? { previewUrl } : {}),
    ...stamp,
    children: [{ type: "formatted", text: "" }],
  };
};

/** 在光标处插入当前播放时间戳（无选区时落到文末）；快捷键与工具栏按钮共用 */
export const insertVideoTimestamp = async (
  editor: Editor,
  videoController: MediaController,
  stamp: VideoRefStamp = {}
) => {
  const timestampNode = await createTimestampElement(videoController, stamp);
  ensureVideoNoteSelection(editor);

  Transforms.collapse(editor, { edge: "end" });
  Transforms.insertNodes(editor, timestampNode as never);
  Transforms.insertNodes(editor, { type: "formatted", text: "" } as never);
  ReactEditor.focus(editor);
};

/** 转录摘录的引用块：时间戳 + 原句 */
export const transcriptQuoteNode = (text: string, timeSec: number, stamp: VideoRefStamp = {}) => ({
  type: "blockquote",
  children: [
    {
      type: "paragraph",
      children: [
        { type: "formatted", text: "" },
        {
          type: "video-timestamp",
          time: timeSec,
          ...stamp,
          children: [{ type: "formatted", text: "" }],
        },
        { type: "formatted", text: ` ${text}` },
      ],
    },
  ],
});

/** 插入转录摘录：空段落保留为引用块之后的输入位置，失败时不删除原正文。 */
export const insertTranscriptQuote = (
  editor: Editor,
  text: string,
  timeSec: number,
  stamp: VideoRefStamp = {}
) => {
  ensureVideoNoteSelection(editor);
  const anchor = editor.selection?.anchor ?? Editor.end(editor, []);
  const blockPath = anchor.path.slice(0, 1);
  const block = Node.get(editor, blockPath) as { type?: string };
  const replaceEmpty = block.type === "paragraph" && !Node.string(block as Node).trim();
  const quote = transcriptQuoteNode(text, timeSec, stamp);
  const at = replaceEmpty ? blockPath : Path.next(blockPath);
  Editor.withoutNormalizing(editor, () => {
    Transforms.insertNodes(editor, quote as never, { at });
    if (!replaceEmpty) Transforms.insertNodes(editor, createParagraph(), { at: Path.next(at) });
  });
  Transforms.select(editor, Editor.start(editor, Path.next(at)));
  ReactEditor.focus(editor);
};

const timestampCommand = (
  videoController: MediaController,
  stamp: () => VideoRefStamp
): EditorCommand => ({
  id: "host.video-note.timestamp",
  get title() {
    return videoSurfaceT("command.timestamp");
  },
  run: async editor => {
    try {
      await insertVideoTimestamp(editor, videoController, stamp());
    } catch (error) {
      reportVideoNoteInsertionError(error);
    }
  },
});

/** 视频页专属：插入当前时间戳（渲染与定位由正文 kit 的 video-ref 扩展负责） */
export const createVideoTimestampExtension = (
  videoController: MediaController,
  stamp: () => VideoRefStamp = () => ({})
) =>
  defineExtension({
    id: "host.video-note.timestamp-insert",
    commands: [timestampCommand(videoController, stamp)],
    hotkeys: [{ key: "mod+shift+t", command: "host.video-note.timestamp" }],
  });
