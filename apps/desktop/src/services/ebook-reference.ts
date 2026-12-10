import type { EbookReferenceElement } from "@/editor-extensions/ebook-ref/types";
import useSettingStore from "@/stores/useSettingStore";
import { getActivePageChatContext } from "./active-page-chat-context";
import { openPage } from "./page-navigation";

export async function navigateEbookReference(
  target: Pick<
    EbookReferenceElement,
    "databaseName" | "bookId" | "chapterIndex" | "cfi" | "annotationId"
  >
): Promise<void> {
  const database = useSettingStore.getState().setting.database.active;
  if (
    target.databaseName &&
    target.databaseName.replace(/\.db$/, "") !== database.replace(/\.db$/, "")
  ) {
    throw new Error("请在来源资料库中打开电子书");
  }
  const active = getActivePageChatContext("ebook-detail");
  if (active?.entityId === target.bookId) {
    if (target.annotationId && active.onNavigateEbookAnnotation?.(target.annotationId)) return;
    if (
      active.onNavigateEbookCitation?.({
        bookId: target.bookId,
        chapterIndex: target.chapterIndex,
        cfi: target.cfi,
      })
    ) {
      return;
    }
  }
  await openPage("ebook-detail", {
    bookId: target.bookId,
    chapter: target.chapterIndex,
    ...(target.cfi ? { cfi: target.cfi } : {}),
    ...(target.annotationId ? { annotation: target.annotationId } : {}),
  });
}
