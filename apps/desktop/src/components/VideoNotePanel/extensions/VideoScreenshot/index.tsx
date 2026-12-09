import { videoSurfaceT } from "@/services/video-surface.binding";
import { Editor, Path, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import {
  setOrInsertNode,
  defineExtension,
  type EditorCommand,
  type EditorHotkey,
} from "@tau/editor";
import type { VideoController } from "../../VideoController";
import {
  ensureVideoNoteSelection,
  reportVideoNoteInsertionError,
  VideoFrameUnavailable,
} from "../insertion";
import type { VideoRefStamp, VideoScreenshotElement } from "@/editor-extensions/video-ref/types";

export type { VideoScreenshotElement } from "@/editor-extensions/video-ref/types";

const createScreenshotElement = async (
  videoController: VideoController,
  stamp: VideoRefStamp
): Promise<VideoScreenshotElement | null> => {
  const imageUrl = await videoController.captureVideoFrame();
  if (!imageUrl) return null;

  return {
    type: "video-screenshot",
    url: imageUrl,
    time: videoController.getCurrentTime(),
    caption: "",
    ...stamp,
    children: [{ type: "formatted", text: "" }],
  };
};

/** 在光标处插入当前帧截图（无选区时落到文末）；快捷键与工具栏按钮共用 */
export const insertVideoScreenshot = async (
  editor: Editor,
  videoController: VideoController,
  stamp: VideoRefStamp = {}
) => {
  const screenshotNode = await createScreenshotElement(videoController, stamp);
  if (!screenshotNode) throw new VideoFrameUnavailable();
  ensureVideoNoteSelection(editor);

  const path = setOrInsertNode(editor, screenshotNode as never);
  if (!path) return;

  const nextPath = Path.next(path);
  ReactEditor.focus(editor);
  Transforms.insertNodes(
    editor,
    { type: "paragraph", children: [{ type: "formatted", text: "" }] } as never,
    { at: nextPath, select: true }
  );
};

/** 截图与播放控制命令 */
const videoControlCommands = (
  videoController: VideoController,
  stamp: () => VideoRefStamp
): EditorCommand[] => [
  {
    id: "host.video-note.screenshot",
    get title() {
      return videoSurfaceT("command.screenshot");
    },
    run: async editor => {
      try {
        await insertVideoScreenshot(editor, videoController, stamp());
      } catch (error) {
        reportVideoNoteInsertionError(error);
      }
    },
  },
  {
    id: "host.video-note.play",
    get title() {
      return videoSurfaceT("command.play");
    },
    run: () => {
      videoController.play();
    },
  },
  {
    id: "host.video-note.pause",
    get title() {
      return videoSurfaceT("command.pause");
    },
    run: () => {
      videoController.pause();
    },
  },
  {
    id: "host.video-note.toggle-play",
    get title() {
      return videoSurfaceT("command.togglePlay");
    },
    run: () => {
      videoController.togglePlay();
    },
  },
];

/** 视频页专属：截帧与播放控制（渲染与定位由正文 kit 的 video-ref 扩展负责） */
export const createVideoScreenshotExtension = (
  videoController: VideoController,
  stamp: () => VideoRefStamp = () => ({})
) =>
  defineExtension({
    id: "host.video-note.screenshot-insert",
    commands: videoControlCommands(videoController, stamp),
    hotkeys: [
      { key: "mod+shift+s", command: "host.video-note.screenshot" },
      { key: "mod+shift+l", command: "host.video-note.play" },
      { key: "mod+shift+p", command: "host.video-note.toggle-play" },
    ] as EditorHotkey[],
  });
