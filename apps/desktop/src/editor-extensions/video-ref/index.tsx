/**
 * 视频引用的渲染：时间戳胶囊与视频截图在任何正文里都能认出来源、悬停查看、定位预览。
 * 插入、截帧、转录摘录与控制当前播放器只在视频页注入（VideoNotePanel/extensions）。
 */

import { Editor, Element, Node, Path, Range, Text, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import {
  defineElement,
  defineExtension,
  type EditorCommand,
  type ElementRenderProps,
  type Plugin,
} from "@tau/editor";
import {
  videoScreenshotElementDefinition,
  videoTimestampElementDefinition,
} from "../element-definitions";
import { VideoScreenshot } from "./components/VideoScreenshot";
import { VideoTimestamp } from "./components/VideoTimestamp";
import type { VideoScreenshotElement, VideoTimestampElement } from "./types";
import {
  videoRefEditorHost,
  VideoRefEditorContext,
  withVideoRefCopy,
  restoreVideoRefSelection,
} from "./editorContext";
import { locateVideo } from "./locator";
import { isVideoSourceRef } from "@/types/video-source";

/** 行内 void 两侧补零宽字符（光标落点守护；与内核 inline-math 的规则同款） */
export const withInlineVoidPadding =
  (type: string): Plugin =>
  editor => {
    const { normalizeNode } = editor;
    const zeroWidthChar = "\uFEFF";

    editor.normalizeNode = entry => {
      const [node, path] = entry;

      if ((node as { type?: string }).type === type) {
        const parentNode = Node.parent(editor, path);
        const isFirstChild = !Path.hasPrevious(path);
        const isLastChild = path[path.length - 1] === parentNode.children.length - 1;

        const nextPath = Path.next(path);

        let hasPreviousAdjacentInlineVoid = false;
        if (!isFirstChild) {
          const prevSibling = Node.get(editor, Path.previous(path));
          hasPreviousAdjacentInlineVoid = (prevSibling as { type?: string }).type === type;
        }

        if (isLastChild) {
          Transforms.insertNodes(editor, { type: "formatted", text: zeroWidthChar } as never, {
            at: nextPath,
          });
        }
        if (isFirstChild || hasPreviousAdjacentInlineVoid) {
          Transforms.insertNodes(editor, { type: "formatted", text: zeroWidthChar } as never, {
            at: path,
          });
        }
      }

      if (Text.isText(node) && (node as { type?: string }).type !== "formatted") {
        Transforms.setNodes(editor, { type: "formatted" } as never, { at: path });
        return;
      }

      normalizeNode(entry);
    };

    return editor;
  };

const selectedTimestamp = (editor: Editor) => {
  if (!editor.selection || !Range.isCollapsed(editor.selection)) return undefined;
  const [entry] = Editor.nodes(editor, {
    match: node => Element.isElement(node) && node.type === "video-timestamp",
  });
  return entry?.[0] as VideoTimestampElement | undefined;
};

/** 光标选中时间戳时 ↵ 打开预览，焦点进入预览 */
const openSelectedCommand: EditorCommand = {
  id: "host.video-ref.open",
  when: editor => !!selectedTimestamp(editor),
  run: (editor, ctx) => {
    const element = selectedTimestamp(editor);
    if (!element) return;
    const dom = ReactEditor.toDOMNode(editor as ReactEditor, element);
    const host = videoRefEditorHost(editor);
    const source = isVideoSourceRef(element.source) ? element.source : host?.inferred;
    if (!source) return;
    ctx.event?.preventDefault();
    locateVideo(source, element.time, {
      contentId: host?.contentId,
      element: dom.querySelector<HTMLElement>("[data-video-ref]"),
      keyboard: true,
      origin: element.origin,
      restoreFocus: () => restoreVideoRefSelection(editor, element),
    });
  },
};

export const videoRefExtension = defineExtension({
  id: "host.video-timestamp",
  elements: [
    defineElement({
      ...videoTimestampElementDefinition,
      render: ({ attributes, element, children }: ElementRenderProps<VideoTimestampElement>) => (
        <VideoTimestamp attributes={attributes} element={element}>
          {children}
        </VideoTimestamp>
      ),
    }),
  ],
  plugins: [withInlineVoidPadding("video-timestamp"), withVideoRefCopy],
  layers: [VideoRefEditorContext],
  commands: [openSelectedCommand],
  hotkeys: [{ key: "enter", command: "host.video-ref.open" }],
});

export const videoScreenshotExtension = defineExtension({
  id: "host.video-screenshot",
  elements: [
    defineElement({
      ...videoScreenshotElementDefinition,
      render: ({ attributes, element, children }: ElementRenderProps<VideoScreenshotElement>) => (
        <VideoScreenshot attributes={attributes} element={element}>
          {children}
        </VideoScreenshot>
      ),
      drag: true,
    }),
  ],
});

export type { VideoScreenshotElement, VideoTimestampElement } from "./types";
export { formatTimestamp } from "./types";
