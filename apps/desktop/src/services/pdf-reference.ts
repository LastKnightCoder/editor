import type { PdfReferenceElement } from "@/editor-extensions/pdf-ref/types";
import useSettingStore from "@/stores/useSettingStore";
import { getActivePageChatContext } from "./active-page-chat-context";
import { openPage } from "./page-navigation";

export async function navigatePdfReference(
  target: Pick<PdfReferenceElement, "databaseName" | "pdfId" | "pageNumber" | "annotationId">
): Promise<void> {
  const database = useSettingStore.getState().setting.database.active;
  if (
    target.databaseName &&
    target.databaseName.replace(/\.db$/, "") !== database.replace(/\.db$/, "")
  ) {
    throw new Error("请在来源资料库中打开 PDF");
  }
  const active = getActivePageChatContext("pdf-detail");
  if (active?.entityId === target.pdfId) {
    if (target.annotationId && active.onNavigatePdfAnnotation?.(target.annotationId)) return;
    if (active.onNavigatePdfCitation?.({ pdfId: target.pdfId, pageNumber: target.pageNumber }))
      return;
  }
  await openPage("pdf-detail", {
    pdfId: target.pdfId,
    page: target.pageNumber,
    ...(target.annotationId ? { annotation: target.annotationId } : {}),
  });
}
