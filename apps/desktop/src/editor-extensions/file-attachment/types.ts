import type { Descendant } from "slate";

export interface FileAttachmentElement {
  type: "file-attachment";
  fileName: string;
  filePath: string;
  localFilePath?: string;
  isLocal: boolean;
  fileSize?: number;
  uuid: string;
  children: Descendant[];
}
