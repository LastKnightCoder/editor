import { Editor, Node, Transforms, type Descendant } from "slate";
import type { PdfDockExcerptPayload } from "@/services/active-dock-target";
import type { PdfReferenceElement } from "@/editor-extensions/pdf-ref/types";
import { materialQuoteMarkdown } from "@/entity/material-markdown";
import { importFromMarkdown } from "@/utils/markdown";
import { captureEditorSubmission } from "@tau/editor/api";

export async function commitPdfExcerpt(
  editor: Editor,
  payload: PdfDockExcerptPayload,
  databaseName: string,
  available: () => boolean,
  prepareImage?: (reference: string) => Promise<string>
): Promise<boolean> {
  const submission = captureEditorSubmission(editor);
  try {
    if (!available() || submission.check()) return false;
    const imageUrl =
      payload.imageUrl && prepareImage ? await prepareImage(payload.imageUrl) : payload.imageUrl;
    if (!available() || submission.check()) return false;
    const nodes = pdfExcerptNodes({ ...payload, imageUrl }, databaseName);
    return (
      submission.commit(() => {
        appendPdfExcerpt(editor, nodes);
      }).status === "committed"
    );
  } finally {
    submission.dispose();
  }
}

export function pdfExcerptNodes(
  payload: PdfDockExcerptPayload,
  databaseName: string
): Descendant[] {
  const markdown = materialQuoteMarkdown({
    quote: payload.quote ?? "",
    note: payload.note ?? "",
    meta: "",
    imageUrl: payload.imageUrl,
    title: `${payload.sourceTitle} P.${payload.pageNumber}`,
  });
  const nodes = importFromMarkdown(markdown);
  // 出处是定位节点，不能把标题当 Markdown 再解析。
  const reference: PdfReferenceElement = {
    type: "pdf-ref",
    databaseName,
    pdfId: payload.pdfId,
    pageNumber: payload.pageNumber,
    ...(payload.annotationId ? { annotationId: payload.annotationId } : {}),
    label: `PDF · ${payload.sourceTitle} · P${payload.pageNumber}`,
    children: [{ type: "formatted", text: "" }],
  };
  return [
    ...nodes,
    {
      type: "paragraph",
      children: [{ type: "formatted", text: "" }, reference, { type: "formatted", text: "" }],
    },
  ];
}

export function appendPdfExcerpt(editor: Editor, nodes: Descendant[]): void {
  const empty =
    editor.children.length === 1 &&
    editor.children[0].type === "paragraph" &&
    Node.string(editor.children[0]) === "";
  Editor.withoutNormalizing(editor, () => {
    Transforms.insertNodes(editor, nodes, { at: [empty ? 0 : editor.children.length] });
    if (!empty) {
      Transforms.insertNodes(
        editor,
        { type: "paragraph", children: [{ type: "formatted", text: "" }] },
        { at: [editor.children.length] }
      );
    }
    Transforms.select(editor, Editor.end(editor, [editor.children.length - 1]));
  });
}
