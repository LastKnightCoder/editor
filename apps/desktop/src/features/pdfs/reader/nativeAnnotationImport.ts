/** 原 PDF 标注的显式导入；每条提交均绑定来源资料库，并在异步边界检查会话取消。 */
import { SNAPSHOT_MAX_PIXELS, type RenderCapability } from "@embedpdf/react/render";
import type { PageInfo } from "@embedpdf/react/runtime";
import { EHighlightColor } from "@/types";
import { uploadResource } from "@/hooks/useUploadResource";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import { colorFromHex } from "./annotationModel";
import type { ReaderAnnotations } from "./data";
import { mergeEngineAnnotation } from "./engineAdapter";
import {
  isNativeMarkup,
  plainTextToNotes,
  type ImportableNativeAnnotation,
  type NativeMarkup,
} from "./nativeAnnotationSource";

export interface NativeImportResult {
  imported: number;
  failures: Array<{ key: string; error: unknown }>;
}

export async function importNativeAnnotations({
  candidates,
  readText,
  render,
  pages,
  store,
  signal,
  fileContext,
}: {
  candidates: ReadonlyArray<{
    annotation: ImportableNativeAnnotation;
    pageIndex: number;
    key: string;
  }>;
  readText: (markup: NativeMarkup) => Promise<string>;
  render: Pick<RenderCapability, "renderPage">;
  pages: readonly PageInfo[];
  store: Pick<ReaderAnnotations, "getRecords" | "upsertObject" | "createArea" | "createMargin">;
  signal: AbortSignal;
  fileContext: LibraryFileContext;
}): Promise<NativeImportResult> {
  const pageByIndex = new Map(pages.map(page => [page.index, page]));
  const result: NativeImportResult = { imported: 0, failures: [] };
  for (const { annotation: ann, pageIndex, key } of candidates) {
    signal.throwIfAborted();
    if (
      store
        .getRecords()
        .some(record => record.annotation.id === key || record.annotation.nativeSourceKey === key)
    )
      continue;
    try {
      const color = colorFromHex(ann.color) ?? EHighlightColor.Yellow;
      const notes = plainTextToNotes(ann.contents, key);
      if (isNativeMarkup(ann)) {
        const text = await readText(ann);
        signal.throwIfAborted();
        const stored = mergeEngineAnnotation(
          null,
          { ...ann, nm: key, contents: null },
          pageIndex,
          text
        );
        stored.contents = ann.contents ?? "";
        stored.custom = { ...stored.custom, text };
        stored.nativeSourceKey = key;
        stored.nativeSourceNm = ann.nm;
        await store.upsertObject(stored, color, notes);
      } else if (ann.subtype === "text") {
        await store.createMargin(pageIndex, { x: ann.rect.x, y: ann.rect.y }, notes, {
          objectId: key,
          nativeSourceKey: key,
          nativeSourceNm: ann.nm,
        });
      } else {
        const page = pageByIndex.get(pageIndex);
        if (!page) throw new Error("PDF 标注引用了不存在的页面");
        const rect = ann.rect;
        const scale = Math.min(
          2,
          Math.sqrt(SNAPSHOT_MAX_PIXELS / Math.max(1, rect.width * rect.height))
        );
        const image = await render.renderPage(page.ref, { rect, scale, format: "png" });
        signal.throwIfAborted();
        const blob = await image.blob();
        signal.throwIfAborted();
        const captureUrl = await uploadResource(
          new File([blob], `pdf-native-area-p${pageIndex + 1}.png`, { type: "image/png" }),
          signal,
          fileContext
        );
        signal.throwIfAborted();
        if (!captureUrl) throw new Error("区域截图上传未返回地址");
        await store.createArea({ rect, captureUrl, pageIndex }, color, {
          objectId: key,
          nativeSourceKey: key,
          nativeSourceNm: ann.nm,
          notes,
        });
      }
      signal.throwIfAborted();
      result.imported += 1;
    } catch (error) {
      signal.throwIfAborted();
      console.error("[pdf-reader] 原 PDF 标注导入失败", { key, error });
      result.failures.push({ key, error });
    }
  }
  return result;
}
