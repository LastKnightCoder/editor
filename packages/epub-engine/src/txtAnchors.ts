import * as CFI from "../vendor/foliate/epubcfi.js";
import { createTextQuoteMatcher } from "./quoteAnchor";
import type { EbookBook, EbookQuoteContext } from "./types";

export interface TxtAnchorTarget {
  id: string;
  text: string;
  context?: EbookQuoteContext;
}

export interface TxtAnchorLocation {
  cfi: string;
  spineIndex: number;
  chapterTitle: string;
  progress: number;
}

/** 只接受全书范围内唯一的最佳原文匹配，重复且无法消歧的引文保持失效。 */
export async function reanchorTxtBook(
  book: EbookBook,
  targets: TxtAnchorTarget[],
  signal?: AbortSignal
): Promise<Map<string, TxtAnchorLocation | null>> {
  const best = new Map<
    string,
    { location: TxtAnchorLocation; score: number; ambiguous: boolean }
  >();
  const sections = book.sections;
  if (!sections) throw new Error("TXT 章节不存在");
  const totalSize = sections.reduce((total, section) => total + (section.size ?? 0), 0);
  let beforeSize = 0;
  for (const [index, section] of sections.entries()) {
    signal?.throwIfAborted();
    const doc = await section.createDocument?.();
    if (doc) {
      const find = createTextQuoteMatcher(doc);
      for (const target of targets) {
        const match = find(target.text, target.context);
        if (!match) continue;
        const previous = best.get(target.id);
        if (!previous || match.score > previous.score) {
          best.set(target.id, {
            location: {
              cfi: CFI.joinIndir(CFI.fake.fromIndex(index), CFI.fromRange(match.range)),
              spineIndex: index,
              chapterTitle: doc.querySelector("h1")?.textContent ?? "",
              progress: totalSize
                ? (beforeSize + (section.size ?? 0) * match.fraction) / totalSize
                : 0,
            },
            score: match.score,
            ambiguous: match.ambiguous,
          });
        } else if (match.score === previous.score) previous.ambiguous = true;
      }
    }
    beforeSize += section.size ?? 0;
    if (index % 16 === 15) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  signal?.throwIfAborted();
  return new Map(
    targets.map(target => {
      const match = best.get(target.id);
      return [target.id, match && !match.ambiguous ? match.location : null];
    })
  );
}
