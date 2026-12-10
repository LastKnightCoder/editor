import {
  findQuoteRangeInDocument,
  getOverlayerDrawer,
  type FoliateViewElement,
} from "@tau/epub-engine";
import { COLOR_SPECS } from "@/features/pdfs/reader/annotationModel";
import type { EbookAnnotation } from "@/types";

const drawnKeys = new WeakMap<object, Set<string>>();

export function syncEbookAnnotationOverlays(
  view: FoliateViewElement,
  annotations: readonly EbookAnnotation[]
): void {
  for (const item of view.renderer?.getContents() ?? []) {
    const layer = item.overlayer;
    if (!layer) continue;
    for (const key of drawnKeys.get(layer) ?? []) layer.remove(key);
    const next = new Set<string>();
    drawnKeys.set(layer, next);
    for (const ann of annotations) {
      if (ann.spineIndex !== item.index || !ann.cfi) continue;
      let range: Range | null = null;
      try {
        const resolved = view.resolveCFI(ann.cfi);
        const anchor = resolved?.index === item.index ? resolved.anchor(item.doc) : null;
        if (
          anchor &&
          "startContainer" in anchor &&
          anchor.toString().replace(/\s+/g, " ").trim() ===
            ann.quoteText.replace(/\s+/g, " ").trim()
        )
          range = anchor;
      } catch {
        // 文件修订后由原文与上下文恢复锚点。
      }
      range ??= findQuoteRangeInDocument(item.doc, ann.quoteText, ann.quoteContext);
      if (!range) continue;
      layer.add(ann.cfi, range, getOverlayerDrawer(ann.style), {
        color: COLOR_SPECS[ann.color]?.pdfHex ?? "#fde58b",
      });
      next.add(ann.cfi);
    }
  }
}
