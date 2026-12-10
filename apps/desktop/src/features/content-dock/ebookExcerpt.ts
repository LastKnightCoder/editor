import { Editor, type Descendant } from "slate";
import type { EbookDockExcerptPayload } from "@/services/active-dock-target";
import type { EbookReferenceElement } from "@/editor-extensions/ebook-ref/types";
import { materialQuoteMarkdown } from "@/entity/material-markdown";
import { importFromMarkdown } from "@/utils/markdown";
import { captureEditorSubmission } from "@tau/editor/api";
import { appendPdfExcerpt } from "./pdfExcerpt";

export async function commitEbookExcerpt(
  editor: Editor,
  payload: EbookDockExcerptPayload,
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
    const nodes = ebookExcerptNodes({ ...payload, imageUrl }, databaseName);
    return (
      submission.commit(() => {
        appendPdfExcerpt(editor, nodes);
      }).status === "committed"
    );
  } finally {
    submission.dispose();
  }
}

export function ebookExcerptNodes(
  payload: EbookDockExcerptPayload,
  databaseName: string
): Descendant[] {
  const loc = payload.chapterTitle || `第 ${payload.chapterIndex + 1} 章`;
  const markdown = materialQuoteMarkdown({
    quote: payload.quote ?? "",
    note: payload.note ?? "",
    meta: "",
    imageUrl: payload.imageUrl,
    title: `${payload.sourceTitle} · ${loc}`,
  });
  const nodes = importFromMarkdown(markdown);
  const reference: EbookReferenceElement = {
    type: "ebook-ref",
    databaseName,
    bookId: payload.bookId,
    chapterIndex: payload.chapterIndex,
    ...(payload.cfi ? { cfi: payload.cfi } : {}),
    ...(payload.annotationId ? { annotationId: payload.annotationId } : {}),
    label: `电子书 · ${payload.sourceTitle} · ${loc}`,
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
