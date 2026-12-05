/** BibTeX 复制：PDF 列表、批量栏、信息弹窗与阅读页共用 */

import { pdfText, pdfValue } from "./i18n";
import { toast } from "@tau/ui";
import { bibKey, formatBibtex, type PdfEntry } from "./model";

type BibSource = Pick<PdfEntry, "id" | "title" | "author" | "year" | "venue" | "doi">;

export function entryBibtex(entry: BibSource) {
  const fields = {
    title: entry.title,
    author: entry.author,
    year: entry.year,
    venue: entry.venue,
    doi: entry.doi,
  };
  return formatBibtex(fields, bibKey(fields, `pdf${entry.id}`));
}

export async function copyBibtex(entries: BibSource[]) {
  try {
    await navigator.clipboard.writeText(entries.map(entryBibtex).join("\n\n"));
    toast.success(pdfText("bib.copied", { count: pdfValue(entries.length) }));
  } catch {
    toast.error(pdfText("feedback.copyFailed"));
  }
}
