import type { PdfImportResult } from "@tau/shared/browser-companion";
import { pageKeyOf } from "./messages";

export const pdfHandoffKey = (url: string) => `pdf-handoff:${pageKeyOf(url)}`;

export type PdfHandoffState =
  | { state: "running"; connectionId: string }
  | { state: "done"; result: PdfImportResult }
  | { state: "failed"; error: string };
