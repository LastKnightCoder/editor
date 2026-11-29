import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createEditor, Editor, Node, Transforms, type Descendant } from "slate";
import { ReactEditor } from "slate-react";
import * as Y from "yjs";
import { NodeTree, type ContentNode } from "@tau/collaboration";
import { createNodeTreeDocument } from "@tau/editor-collab";
import { createParagraph } from "@tau/editor/api/paragraph";
import { toast } from "@tau/ui";
import useDynamicExtensionsStore from "@/stores/useDynamicExtensionsStore";
import { getContentKit, prepareContentContracts, prepareNewContent } from "@/services/editorKit";
import { desktopContentPlugins } from "../../../../../shared/content-plugins";
import { VideoController } from "../../VideoController";
import {
  createVideoTimestampExtension,
  insertTranscriptQuote,
  insertVideoTimestamp,
  transcriptQuoteNode,
} from "../VideoTimestamp";
import { createVideoScreenshotExtension, insertVideoScreenshot } from "../VideoScreenshot";

const disposals: (() => void)[] = [];
beforeAll(() => useDynamicExtensionsStore.getState().initExtensions(), 30_000);
beforeEach(() => {
  // 无界面的正文回归只替换取帧与 DOM 聚焦边界。
  vi.spyOn(ReactEditor, "focus").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
});

async function openNote(
  initial: Descendant[] = [createParagraph()],
  missingVideoContracts = false
) {
  const video = document.createElement("video");
  video.currentTime = 23;
  const controller = new VideoController(() => video);
  const capture = vi.spyOn(controller, "captureVideoFrame").mockResolvedValue("frame.png");
  const kit = getContentKit().extend({
    extensions: [
      createVideoTimestampExtension(controller),
      createVideoScreenshotExtension(controller),
    ],
    override: true,
  });
  const extensions = missingVideoContracts
    ? kit.extensions.filter(
        extension =>
          !extension.elements?.some(
            element => element.type === "video-timestamp" || element.type === "video-screenshot"
          )
      )
    : kit.extensions;
  const catalog = await desktopContentPlugins.prepareEditorContracts(extensions);
  const value = await catalog.createDocument(initial);
  const doc = new Y.Doc({ gc: false });
  const tree = new NodeTree(doc);
  await tree.installContracts(catalog.dictionary, null);
  value.content.forEach((node, index) =>
    tree.insertNode(node as ContentNode, null, index, null, true)
  );
  const source = createNodeTreeDocument(tree, { versions: catalog, normalizeOnConnect: false });
  const binding = source.binding;
  if (!binding) throw new Error("Missing node-tree binding");
  const specs = new Map(
    kit.extensions.flatMap(extension =>
      (extension.elements ?? []).map(element => [element.type, element] as const)
    )
  );
  const base = createEditor();
  base.isInline = element => specs.get(element.type)?.kind === "inline";
  base.isVoid = element => specs.get(element.type)?.isVoid ?? false;
  const editor = binding.install(base);
  binding.connect(editor);
  disposals.push(() => {
    binding.disconnect(editor);
    tree.dispose();
    doc.destroy();
  });
  return { editor, tree, controller, capture, kit };
}

type Insertion = "quote" | "timestamp" | "screenshot";
const insert = (note: Awaited<ReturnType<typeof openNote>>, kind: Insertion) => {
  if (kind === "quote") return insertTranscriptQuote(note.editor, "转录原文 Mixed", 23);
  if (kind === "timestamp") return insertVideoTimestamp(note.editor, note.controller);
  return insertVideoScreenshot(note.editor, note.controller);
};
const descendants = (nodes: ContentNode[]): ContentNode[] =>
  nodes.flatMap(node => [node, ...descendants(node.children ?? [])]);

// 空笔记首次摘录曾因缺失契约删掉唯一段落，之后三个入口都无法定位正文末尾。
it.each<Insertion>(["quote", "timestamp", "screenshot"])(
  "新建笔记无编辑器选区时，%s 写入的节点及契约可以二进制重开",
  async kind => {
    const note = await openNote();
    await insert(note, kind);
    const type = kind === "screenshot" ? "video-screenshot" : "video-timestamp";
    const node = descendants(note.tree.read()).find(node => node.type === type);
    expect(node).toMatchObject({ time: 23 });
    expect(note.tree.contract(String(node?.collabId))?.type).toBe(type);
    const reopenedDoc = new Y.Doc();
    Y.applyUpdate(reopenedDoc, Y.encodeStateAsUpdate(note.tree.doc));
    const reopened = new NodeTree(reopenedDoc);
    try {
      expect(reopened.read()).toEqual(note.tree.read());
      expect(() => Editor.end(note.editor, [])).not.toThrow();
    } finally {
      reopened.dispose();
      reopenedDoc.destroy();
    }
  }
);

it.each<Insertion>(["quote", "timestamp", "screenshot"])(
  "已经没有根段落的笔记仍能恢复并执行 %s",
  async kind => {
    const note = await openNote([]);
    await insert(note, kind);
    expect(
      descendants(note.tree.read()).some(
        node => node.type === (kind === "screenshot" ? "video-screenshot" : "video-timestamp")
      )
    ).toBe(true);
    expect(() => Editor.end(note.editor, [])).not.toThrow();
  }
);

it.each<Insertion>(["quote", "screenshot"])(
  "%s 被正文契约拒绝时保留原笔记，仍可继续输入",
  async kind => {
    const note = await openNote([createParagraph()], true);
    const before = structuredClone(note.tree.read());
    await expect(async () => insert(note, kind)).rejects.toThrow();
    expect(note.tree.read()).toEqual(before);
    expect(note.editor.children).toEqual(before);
    Transforms.insertText(note.editor, "仍可输入", { at: Editor.end(note.editor, []) });
    expect(Node.string(note.editor)).toBe("仍可输入");
  }
);

it("时间戳没有预览截图时仍可保存，不写入 undefined 属性", async () => {
  const note = await openNote();
  note.capture.mockResolvedValue(null);
  await insertVideoTimestamp(note.editor, note.controller);
  const node = descendants(note.tree.read()).find(node => node.type === "video-timestamp");
  expect(node).toMatchObject({ time: 23 });
  expect(node).not.toHaveProperty("previewUrl");
});

it("截图不可用时明确失败并保留笔记与选区", async () => {
  const note = await openNote();
  note.capture.mockResolvedValue(null);
  const before = structuredClone(note.tree.read());
  const selection = note.editor.selection;
  await expect(insertVideoScreenshot(note.editor, note.controller)).rejects.toThrow();
  expect(note.tree.read()).toEqual(before);
  expect(note.editor.selection).toEqual(selection);
});

it.each<Insertion>(["timestamp", "screenshot"])("%s 的取帧失败不会修改原笔记或选区", async kind => {
  const note = await openNote();
  note.capture.mockRejectedValue(new Error("frame upload failed"));
  const before = structuredClone(note.tree.read());
  const selection = note.editor.selection;
  await expect(insert(note, kind)).rejects.toThrow("frame upload failed");
  expect(note.tree.read()).toEqual(before);
  expect(note.editor.selection).toEqual(selection);
});

it("没有现成笔记时，摘录初值可通过正式新建正文入口准备契约", async () => {
  const prepared = await (
    await prepareContentContracts()
  ).createDocument([transcriptQuoteNode("原始摘录", 12.5) as Descendant, createParagraph()]);
  const value = await prepareNewContent(prepared.content, prepared.contracts);
  const node = descendants(value.content as ContentNode[]).find(
    node => node.type === "video-timestamp"
  );
  expect(node).toMatchObject({ time: 12.5 });
  expect(value.contracts[String(node?.tauContract)]?.type).toBe("video-timestamp");
});

it.each(["host.video-note.timestamp", "host.video-note.screenshot"])(
  "命令 %s 插入失败时通知用户并保留原正文",
  async id => {
    const note = await openNote([createParagraph()], true);
    const notice = vi.spyOn(toast, "error").mockReturnValue(0);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const command = note.kit.assembly.commands.get(id)?.command;
    if (!command) throw new Error(`Missing command ${id}`);
    Transforms.select(note.editor, Editor.end(note.editor, []));
    const before = structuredClone(note.tree.read());
    await command.run(note.editor, {});
    expect(notice).toHaveBeenCalled();
    expect(note.tree.read()).toEqual(before);
  }
);
