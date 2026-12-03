import React from "react";
import { RenderElementProps } from "slate-react";
import { FileAttachmentElement } from "@/editor-extensions/file-attachment/types";
import { AddParagraph, useNotifier, type EditorLoadingHandle } from "@tau/editor";
import { showInFolder } from "@/commands";
import { remoteResourceToLocal } from "@/utils";
import {
  MissingSyncedResourceCard,
  useMissingSyncedResource,
} from "@/components/MissingSyncedResourceCard";

import { fileAttachmentTranslator } from "../../i18n";

interface IFileAttachmentProps {
  element: FileAttachmentElement;
  attributes: RenderElementProps["attributes"];
  children: React.ReactNode;
}

const FileAttachment = (props: IFileAttachmentProps) => {
  const { element, attributes, children } = props;

  const { fileName, filePath, isLocal, localFilePath = filePath } = element;
  const notifier = useNotifier();
  const missing = useMissingSyncedResource(localFilePath || filePath, { checkOnMount: true });

  const handleClickCard = async () => {
    if (isLocal) {
      try {
        await showInFolder(localFilePath);
      } catch (e) {
        notifier.error(fileAttachmentTranslator.t("file.missing"));
        console.error(e);
      }
      return;
    }
    let progress: EditorLoadingHandle | undefined;
    try {
      progress = notifier.loading(fileAttachmentTranslator.t("file.downloadPending"));
      const localPath = await remoteResourceToLocal(filePath);
      await showInFolder(localPath);
      progress.success(fileAttachmentTranslator.t("file.revealed"));
    } catch (e) {
      if (progress) progress.error(fileAttachmentTranslator.t("file.downloadFailed"));
      else notifier.error(fileAttachmentTranslator.t("file.downloadFailed"));
      console.error(e);
    }
  };

  return (
    <div className="relative" contentEditable={false}>
      <div {...attributes}>
        {missing.info ? (
          <MissingSyncedResourceCard
            info={missing.info}
            kind="file"
            displayName={fileName}
            downloading={missing.downloading}
            error={missing.error}
            onDownload={() => void missing.download()}
          />
        ) : (
          <div
            className="border-line-1 bg-surface hover:bg-hover flex cursor-pointer flex-col gap-[0.5em] border px-[1em] py-[0.75em]"
            onClick={handleClickCard}
          >
            <div className="text-ink-1 text-[1em] font-medium">{fileName}</div>
            <div className="text-ink-3 overflow-hidden text-[0.75em] text-ellipsis whitespace-nowrap">
              {filePath}
            </div>
          </div>
        )}
        {children}
        <AddParagraph element={element} />
      </div>
    </div>
  );
};

export default FileAttachment;
