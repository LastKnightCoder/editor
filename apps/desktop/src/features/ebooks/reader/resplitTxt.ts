import {
  createTxtBookFromSplit,
  decodeTxtBytes,
  reanchorTxtBook,
  type EbookQuoteContext,
  type TxtParseOptions,
} from "@tau/epub-engine";
import { splitTxtInWorker } from "../txtSplitPreview";
import type { EbookAnnotation, EbookBookmark, EbookParseOptionsUpdate } from "@/types";

export async function prepareTxtResplit(
  bytes: Uint8Array,
  fileName: string,
  options: TxtParseOptions,
  annotations: EbookAnnotation[],
  bookmarks: EbookBookmark[],
  current: { text: string; context?: EbookQuoteContext; progress: number },
  signal: AbortSignal
): Promise<NonNullable<EbookParseOptionsUpdate["anchors"]>> {
  const decoded = decodeTxtBytes(bytes, options.encoding);
  const split = await splitTxtInWorker(decoded.text, options, decoded.detectedEncoding, signal);
  const book = createTxtBookFromSplit(split, fileName);
  try {
    const targets = [
      ...annotations.map(ann => ({
        id: `annotation:${ann.id}`,
        text: ann.quoteText,
        context: ann.quoteContext,
      })),
      ...bookmarks.map(bookmark => ({ id: `bookmark:${bookmark.id}`, text: bookmark.excerpt })),
      { id: "current", text: current.text, context: current.context },
    ];
    const locations = await reanchorTxtBook(book, targets, signal);
    const patches = (rows: Array<EbookAnnotation | EbookBookmark>, kind: string) =>
      rows.map(row => ({
        id: row.id,
        expectedUpdateTime: row.updateTime,
        ...(locations.get(`${kind}:${row.id}`) ?? {
          cfi: "",
          spineIndex: -1,
          chapterTitle: row.chapterTitle,
          progress: row.progress,
        }),
      }));
    const location = locations.get("current");
    return {
      annotations: patches(annotations, "annotation"),
      bookmarks: patches(bookmarks, "bookmark"),
      lastCfi: location?.cfi ?? null,
      lastChapterTitle: location?.chapterTitle ?? null,
      progress: location?.progress ?? current.progress,
    };
  } finally {
    book.destroy?.();
  }
}
