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

type TakeSnapshot = ReturnType<typeof createReaderInteraction>["takeSnapshot"];

export async function convertPdfSelectionToCard(
  createMarkup: () => Promise<PdfAnnotation[]>,
  scope: MaterialActionScope
): Promise<void> {
  assertMaterialActionActive(scope);
  const [first] = await createMarkup();
  assertMaterialActionActive(scope);
  if (first) await convertMaterialToCard({ kind: "pdf-annotation", id: first.id }, scope);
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
