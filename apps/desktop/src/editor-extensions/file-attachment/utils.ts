import { Editor } from "slate";
import { setOrInsertNode } from "@tau/editor";
import { normalizeAttachmentFileSize } from "@tau/shared/file-attachment";
import { getFileBaseName } from "@/commands";
import { v4 as getId } from "uuid";
import type { FileAttachmentElement } from "./types";

export const insertFileAttachment = async (
  editor: Editor,
  filePath: string,
  isLocal: boolean,
  fileName?: string,
  fileSize?: number
) => {
  const resolvedFileName = fileName || (await getFileBaseName(filePath));
  const normalizedSize = normalizeAttachmentFileSize(fileSize);
  const uuid = getId();

  const fileAttachmentNode: FileAttachmentElement = {
    type: "file-attachment",
    uuid,
    filePath,
    fileName: resolvedFileName,
    isLocal,
    ...(normalizedSize !== undefined ? { fileSize: normalizedSize } : {}),
    children: [
      {
        type: "formatted",
        text: "",
      },
    ],
  };

  return setOrInsertNode(editor, fileAttachmentNode);
};
