import type { FormattedText } from "@tau/editor";

export interface PdfReferenceElement {
  type: "pdf-ref";
  databaseName?: string;
  pdfId: number;
  pageNumber: number;
  annotationId?: number;
  label?: string;
  children: FormattedText[];
}
