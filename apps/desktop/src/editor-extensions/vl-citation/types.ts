import type { FormattedText } from "@tau/editor";

/** Notebook 资料的行内原文溯源引用（void 行内原子，单击直达定位） */
export interface VLCitationElement {
  type: "vl-citation";
  databaseName?: string;
  projectId?: number;
  resourceId: number;
  resourceName?: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
  page?: number;
  annotationId?: number;
  label?: string;
  previewText?: string;
  children: FormattedText[];
}
