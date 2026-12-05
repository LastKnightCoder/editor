import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { Editor, createEditorKit, type EditorRef } from "@tau/editor";
import { standardExtensions } from "@tau/editor/presets/standard";
import { createLocalYjsDocument } from "@tau/editor-collab/local";
import { Node, type Descendant } from "slate";
import { expect, it } from "vitest";
import { IEditorSlots } from "@tau/editor/extensions/media/services";
import { createDefaultEditorSlots } from "@tau/editor/extensions/media/slots";
import pdfRefExtension from "@/editor-extensions/pdf-ref";
import { getMarkdown, importFromMarkdown } from "@/utils/markdown";
import { commitPdfExcerpt, pdfExcerptNodes } from "../pdfExcerpt";

const payload = {
  pdfId: 7,
  pageNumber: 3,
  sourceTitle: "论文 [来源]",
  annotationId: 9,
  quote: "第一行\n第二行",
  note: "我的想法",
};
const paragraph = (text: string): Descendant => ({
  type: "paragraph",
  children: [{ type: "formatted", text }],
});

it.each(["", "已有正文"])("摘入多行引用和截图保留 %s 及来源，协同历史可撤销重做", async initial => {
  const original = [paragraph(initial)];
  const local = createLocalYjsDocument(original);
  const kit = createEditorKit({
    extensions: [...standardExtensions, pdfRefExtension],
    services: [register => register(IEditorSlots, createDefaultEditorSlots())],
  });
  const host = document.createElement("div"),
    root = createRoot(host),
    ref = createRef<EditorRef>();
  document.body.append(host);
  try {
    await act(async () =>
      root.render(<Editor ref={ref} kit={kit} document={local.document} readonly={false} />)
    );
    const editor = ref.current?.getEditor();
    if (!editor) throw new Error("编辑器未就绪");
    let success = false;
    await act(async () => {
      success = await commitPdfExcerpt(
        editor,
        { ...payload, imageUrl: "https://example.com/capture.png" },
        "research",
        () => true
      );
    });
    expect(success).toBe(true);
    const inserted = local.getContent();
    expect(Node.string(editor)).toContain("第一行");
    expect(Node.string(editor)).toContain("第二行");
    if (initial) expect(Node.string(editor)).toContain(initial);
    const references = [...Node.nodes(editor)].filter(
      ([node]) => "type" in node && node.type === "pdf-ref"
    );
    expect(references.map(([node]) => node)).toMatchObject([
      { pdfId: 7, pageNumber: 3, annotationId: 9, databaseName: "research" },
    ]);
    expect([...Node.nodes(editor)].some(([node]) => "type" in node && node.type === "image")).toBe(
      true
    );
    await act(async () => local.undo());
    expect(local.getContent()).toEqual(original);
    await act(async () => local.redo());
    expect(local.getContent()).toEqual(inserted);
  } finally {
    await act(async () => root.unmount());
    local.dispose();
    host.remove();
  }
});

it("冻结后拒绝新插入，冻结再恢复不会复活在途截图写入", async () => {
  const local = createLocalYjsDocument([paragraph("保留")]);
  const kit = createEditorKit({
    extensions: [...standardExtensions, pdfRefExtension],
    services: [register => register(IEditorSlots, createDefaultEditorSlots())],
  });
  const host = document.createElement("div"),
    root = createRoot(host),
    ref = createRef<EditorRef>();
  document.body.append(host);
  const render = (readonly: boolean) =>
    act(async () =>
      root.render(<Editor ref={ref} kit={kit} document={local.document} readonly={readonly} />)
    );
  let finish!: (url: string) => void;
  try {
    await render(false);
    const editor = ref.current?.getEditor();
    if (!editor) throw new Error("编辑器未就绪");
    const pending = commitPdfExcerpt(
      editor,
      { ...payload, imageUrl: "/capture.png" },
      "research",
      () => true,
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    await render(true);
    expect(await commitPdfExcerpt(editor, payload, "research", () => true)).toBe(false);
    await render(false);
    finish("https://example.com/prepared.png");
    expect(await pending).toBe(false);
    expect(local.getContent().map(node => Node.string(node))).toEqual(["保留"]);
  } finally {
    await act(async () => root.unmount());
    local.dispose();
    host.remove();
  }
});

it("PDF 来源在 Markdown 往返后仍保留定位身份", () => {
  const nodes = pdfExcerptNodes(payload, "research.db");
  const restored = importFromMarkdown(getMarkdown(nodes));
  const refs = restored
    .flatMap(node => [...Node.nodes(node)])
    .filter(([node]) => "type" in node && node.type === "pdf-ref");
  expect(refs.map(([node]) => node)).toMatchObject([
    {
      pdfId: payload.pdfId,
      pageNumber: payload.pageNumber,
      annotationId: payload.annotationId,
      databaseName: "research.db",
    },
  ]);
  expect(importFromMarkdown(getMarkdown(restored))).toEqual(restored);
});
