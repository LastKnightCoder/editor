import { selectFile, getFileBaseName } from "@/commands";
import { captureLibraryFiles } from "@/services/library-files";
import { copyFileToLocal } from "@/utils/resouce";

const PDF_CONFIG = {
  extensions: ["pdf"],
  typeName: "PDF",
  mimeType: "application/pdf",
};

export interface ImportLocalBookResult {
  fileName: string;
  filePath: string;
}

export const importLocalPdf = async (): Promise<ImportLocalBookResult | null> => {
  const { context, commands } = await captureLibraryFiles();
  const config = PDF_CONFIG;
  const filePath = await selectFile({
    properties: ["openFile"],
    filters: [{ name: config.typeName, extensions: config.extensions }],
  });

  if (!filePath || filePath.length === 0) {
    return null;
  }

  const fileName = await getFileBaseName(filePath[0]);
  const fileContent = (await commands.readBinaryFile(filePath[0])) as Uint8Array<ArrayBuffer>;
  const file = new File([fileContent], fileName, {
    type: config.mimeType,
  });

  const storedPath = await copyFileToLocal(file, fileName, context);

  return {
    fileName,
    filePath: storedPath,
  };
};
