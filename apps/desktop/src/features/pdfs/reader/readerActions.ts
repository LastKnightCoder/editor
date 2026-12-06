import { readLibraryFileContext } from "@/commands/library-storage";
import { uploadResource } from "@/hooks/useUploadResource";
import { convertMaterialToCard } from "@/services/material-to-card";
import {
  assertMaterialActionActive,
  type MaterialActionScope,
} from "@/services/material-action-scope";
import type { AreaAnnotationData, EHighlightColor, PdfAnnotation } from "@/types";
import type { ReaderAnnotations } from "./data";
import type { createReaderInteraction } from "./readerInteraction";
import type { createAnnotationSync } from "./annotationSync";
import { appendMarkdownToNotes, type QuickAiBubbleState } from "./pdfQuickAi";
import { pdfText } from "../i18n";
import type { PdfQuote } from "./annotationModel";

type TakeSnapshot = ReturnType<typeof createReaderInteraction>["takeSnapshot"];

export async function insertPdfSelectionExcerpt(
  readText: () => Promise<string>,
  insert: (text: string, scope: MaterialActionScope) => Promise<boolean> | boolean,
  scope: MaterialActionScope
): Promise<boolean> {
  assertMaterialActionActive(scope);
  const text = await readText();
  assertMaterialActionActive(scope);
  if (!text) return false;
  const saved = await insert(text, scope);
  assertMaterialActionActive(scope);
  return saved;
}

export async function preparePdfQuickAiQuote(bubble: QuickAiBubbleState): Promise<PdfQuote> {
  assertMaterialActionActive(bubble.scope);
  let imageUrl = bubble.sourceImageUrl;
  if (bubble.sourceKind === "area" && !imageUrl) {
    if (!bubble.sourceArea) throw new Error(pdfText("quickAi.imageReadFailed"));
    imageUrl = await uploadPdfBlob(bubble.sourceArea.blob, bubble.scope);
  }
  assertMaterialActionActive(bubble.scope);
  return {
    kind: bubble.sourceKind,
    pageNumber: bubble.pageNumber,
    text: bubble.sourceText,
    ...(imageUrl ? { imageUrl } : {}),
  };
}

export async function savePdfQuickAiNote(
  bubble: QuickAiBubbleState,
  store: Pick<ReaderAnnotations, "updateNotes" | "createArea" | "createMargin">,
  createMarkup: ReturnType<typeof createAnnotationSync>["createFromSelection"],
  hasSelection: boolean,
  color: EHighlightColor
): Promise<PdfAnnotation> {
  const { scope } = bubble;
  assertMaterialActionActive(scope);
  const prefix = `AI ${pdfText(`quickAi.action.${bubble.action}`)}`;
  const append = (notes: PdfAnnotation["notes"]) => {
    assertMaterialActionActive(scope);
    return appendMarkdownToNotes(notes, bubble.text, prefix);
  };
  if (bubble.recordId !== undefined) {
    const saved = await store.updateNotes(bubble.recordId, append);
    assertMaterialActionActive(scope);
    if (saved) return saved;
  } else if (bubble.sourceArea) {
    const area = bubble.sourceArea;
    const captureUrl = bubble.sourceImageUrl ?? (await uploadPdfBlob(area.blob, scope));
    assertMaterialActionActive(scope);
    return store.createArea({ pageIndex: area.pageIndex, rect: area.rect, captureUrl }, color, {
      notes: append([]),
      objectId: `quick-ai-${bubble.id}`,
    });
  } else if (bubble.sourceSelection && hasSelection) {
    const saved = await createMarkup("highlight", color, {
      snapshot: bubble.sourceSelection,
      notes: append([]),
      signal: scope.signal ?? AbortSignal.abort(),
    });
    assertMaterialActionActive(scope);
    if (!saved.length) throw new Error(pdfText("feedback.noteSaveFailed"));
    return saved[0];
  }
  return store.createMargin(
    Math.max(0, bubble.pageNumber - 1),
    { x: bubble.bounds.x, y: bubble.bounds.y },
    append([]),
    { objectId: `quick-ai-${bubble.id}` }
  );
}

export async function convertPdfSelectionToCard(
  createMarkup: () => Promise<PdfAnnotation[]>,
  scope: MaterialActionScope
): Promise<void> {
  assertMaterialActionActive(scope);
  const [first] = await createMarkup();
  assertMaterialActionActive(scope);
  if (first) {
    await convertMaterialToCard(
      { kind: "pdf-annotation", id: first.id },
      { ...scope, preferDock: true }
    );
  }
}

export async function uploadPdfBlob(blob: Blob, scope: MaterialActionScope): Promise<string> {
  assertMaterialActionActive(scope);
  const fileContext = await readLibraryFileContext({
    databaseName: scope.databaseName,
    connectionId: scope.connectionId,
    locationId: scope.locationId,
  });
  assertMaterialActionActive(scope);
  const captureUrl = await uploadResource(
    new File([blob], `pdf-capture-${Date.now()}.png`, { type: blob.type || "image/png" }),
    scope.signal,
    fileContext
  );
  assertMaterialActionActive(scope);
  if (!captureUrl) throw new Error(pdfText("feedback.captureUploadFailed"));
  return captureUrl;
}

export async function uploadPdfSnapshot(
  takeSnapshot: TakeSnapshot,
  scope: MaterialActionScope
): Promise<AreaAnnotationData | null> {
  assertMaterialActionActive(scope);
  const [info, fileContext] = await Promise.all([
    takeSnapshot(),
    readLibraryFileContext({
      databaseName: scope.databaseName,
      connectionId: scope.connectionId,
      locationId: scope.locationId,
    }),
  ]);
  assertMaterialActionActive(scope);
  if (!info) return null;
  const captureUrl = await uploadResource(
    new File([info.blob], `pdf-capture-${Date.now()}.png`, { type: info.blob.type || "image/png" }),
    scope.signal,
    fileContext
  );
  assertMaterialActionActive(scope);
  if (!captureUrl) throw new Error("上传未返回地址");
  return { rect: info.rect, captureUrl, pageIndex: info.pageIndex };
}

export async function savePdfSnapshot(
  takeSnapshot: TakeSnapshot,
  store: Pick<ReaderAnnotations, "createArea">,
  scope: MaterialActionScope,
  color: EHighlightColor
) {
  const area = await uploadPdfSnapshot(takeSnapshot, scope);
  if (!area) return;
  assertMaterialActionActive(scope);
  return store.createArea(area, color);
}
