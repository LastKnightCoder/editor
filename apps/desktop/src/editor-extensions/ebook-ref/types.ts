import type { FormattedText } from "@tau/editor";

export interface EbookReferenceElement {
  type: "ebook-ref";
  databaseName?: string;
  bookId: number;
  chapterIndex: number;
  cfi?: string;
  annotationId?: number;
  label?: string;
  children: FormattedText[];
}
