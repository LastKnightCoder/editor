import { openExternal } from "@/commands/extra";
import { isMediaNoteItemKind, openEntity, openMediaNoteItem } from "@/services/open-content";
import { openMaterial } from "@/services/open-material";
import { openPage } from "@/services/page-navigation";
import { toast } from "@tau/ui";
import { isFlashcardWebUrl, type FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";
import { flashcardsTranslator } from "../i18n";

/** 从闪卡出处锚点直达原处块 / PDF 标注 / 网页，复习页保持 Activity 保活可一键后退返回。 */
export async function jumpToFlashcardSourceAnchor(anchor: FlashcardSourceAnchor): Promise<void> {
  try {
    if (anchor.kind === "entity") {
      const at = anchor.taskId
        ? { taskId: anchor.taskId }
        : typeof anchor.block === "number" && anchor.block >= 0
          ? { block: anchor.block }
          : undefined;
      if (isMediaNoteItemKind(anchor.entityKind)) {
        await openMediaNoteItem(anchor.entityKind, anchor.entityId, at ? { at } : {});
      } else {
        await openEntity({ kind: anchor.entityKind, id: anchor.entityId }, at ? { at } : {});
      }
      toast.info(flashcardsTranslator.t("source.jumpedKeepReviewAlive"));
      return;
    }
    if (anchor.kind === "material") {
      try {
        await openMaterial({ kind: anchor.materialKind, id: anchor.materialId });
      } catch (err) {
        if (anchor.materialKind === "pdf-annotation" && anchor.pdfId) {
          openPage("pdf-detail", { pdfId: anchor.pdfId, annotation: anchor.materialId });
        } else {
          throw err;
        }
      }
      toast.info(flashcardsTranslator.t("source.jumpedKeepReviewAlive"));
      return;
    }
    if (anchor.kind === "web-url") {
      if (!isFlashcardWebUrl(anchor.url))
        throw new Error(flashcardsTranslator.t("source.jumpFailed"));
      await openExternal(anchor.url);
    }
  } catch (error) {
    toast.error(
      error instanceof Error ? error.message : flashcardsTranslator.t("source.jumpFailed")
    );
  }
}
