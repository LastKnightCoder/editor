/**
 * 添加 PDF：本地文件（拖入或选择，可多选；可同时上传到云端）/ 链接（名称从链接推断，可改）。
 * 本地文件交给调用方导入（导入进度在 toast 里），选完即关。
 */

import { pdfText, usePdfI18n } from "../i18n";
import { ebookText, useEbookI18n } from "@/features/ebooks/i18n";
import { useEffect, useRef, useState } from "react";
import { FileUp, FolderOpen } from "lucide-react";
import { Button, Checkbox, Dialog, DialogBody, FileDropZone, Input, Tabs, toast } from "@tau/ui";
import { fileNameFromUrl } from "../model";

type AddTab = "local" | "remote";

export function AddPdfDialog({
  open,
  initialTab = "local",
  canUpload,
  uploadOnImport,
  onUploadOnImportChange,
  onClose,
  onFiles,
  onFolder,
  inheritTag,
  onAddRemote,
}: {
  open: boolean;
  initialTab?: AddTab;
  canUpload: boolean;
  uploadOnImport: boolean;
  onUploadOnImportChange(upload: boolean): void;
  onClose(): void;
  onFiles(files: File[]): void;
  /** 选了文件夹（webkitdirectory）：交给调用方做文件夹导入预览 */
  onFolder(files: File[]): void;
  /** 侧栏当前选中的标签，导入后自动带上 */
  inheritTag?: string | null;
  onAddRemote(url: string, fileName: string): Promise<void>;
}) {
  usePdfI18n();
  useEbookI18n();

  const [tab, setTab] = useState<AddTab>(initialTab);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);

  // 每次打开按入口定页签（空态「添加链接」直接落在链接页）
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const reset = () => {
    setUrl("");
    setName("");
    setNameEdited(false);
  };

  const validUrl = /^https?:\/\/\S+$/i.test(url.trim());
  const fileName = nameEdited ? name.trim() : fileNameFromUrl(url);

  const submitRemote = () => {
    if (!validUrl || !fileName || saving) return;
    setSaving(true);
    const normalizedName = /\.(pdf|epub|mobi|azw3|txt)$/i.test(fileName)
      ? fileName
      : `${fileName}.pdf`;
    onAddRemote(url.trim(), normalizedName)
      .then(onClose)
      .catch(() => toast.error(pdfText("feedback.addFailed")))
      .finally(() => setSaving(false));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      onAfterClose={reset}
      title={ebookText("library.add")}
      locked={saving}
      footer={
        tab === "remote" ? (
          <>
            <Button variant="secondary" size="sm" disabled={saving} onClick={onClose}>
              {pdfText("action.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!validUrl || !fileName}
              onClick={submitRemote}
            >
              {pdfText("action.add")}
            </Button>
          </>
        ) : undefined
      }
    >
      <DialogBody>
        <Tabs<AddTab>
          activeKey={tab}
          onChange={setTab}
          items={[
            {
              key: "local",
              get label() {
                return pdfText("file.localFiles");
              },
              children: (
                <div className="flex flex-col gap-3 pt-3">
                  <FileDropZone
                    accept="application/pdf,application/epub+zip,application/x-mobipocket-ebook,text/plain,.pdf,.epub,.mobi,.azw3,.txt"
                    onFiles={files => {
                      onFiles(files);
                      onClose();
                    }}
                    className="h-[150px]"
                  >
                    <FileUp className="text-ink-3 size-6" strokeWidth={1.5} />
                    <span className="text-tau-meta text-ink-2">
                      {ebookText("library.dropPrefix")}{" "}
                      <span className="text-accent-text">{pdfText("file.choose")}</span>
                    </span>
                    <span className="text-tau-sm text-ink-3">{pdfText("upload.multipleHint")}</span>
                  </FileDropZone>
                  <div className="flex items-center gap-3">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={FolderOpen}
                      onClick={() => folderInput.current?.click()}
                    >
                      {pdfText("import.chooseFolder")}
                    </Button>
                    {inheritTag && (
                      <span className="text-tau-sm text-ink-3 truncate">
                        {pdfText("import.inheritHint", { tag: inheritTag })}
                      </span>
                    )}
                    <input
                      ref={folderInput}
                      type="file"
                      hidden
                      multiple
                      {...{ webkitdirectory: "" }}
                      onChange={e => {
                        const files = Array.from(e.target.files ?? []);
                        e.target.value = "";
                        if (!files.length) return;
                        onFolder(files);
                        onClose();
                      }}
                    />
                  </div>
                  {canUpload && (
                    <Checkbox
                      checked={uploadOnImport}
                      onChange={e => onUploadOnImportChange(e.target.checked)}
                      label={pdfText("upload.cloudOption")}
                    />
                  )}
                </div>
              ),
            },
            {
              key: "remote",
              get label() {
                return pdfText("field.link");
              },
              children: (
                <div className="flex flex-col gap-3.5 pt-3">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-ink-2 text-[12px]">{pdfText("field.link")}</span>
                    <Input
                      data-autofocus
                      value={url}
                      onChange={e => setUrl(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) submitRemote();
                      }}
                      placeholder="https://example.com/book.epub"
                    />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-ink-2 text-[12px]">
                      {pdfText("field.name")}{" "}
                      <span className="text-ink-3">{pdfText("file.nameHint")}</span>
                    </span>
                    <Input
                      value={fileName}
                      onChange={e => {
                        setNameEdited(true);
                        setName(e.target.value);
                      }}
                      onKeyDown={e => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) submitRemote();
                      }}
                      placeholder={ebookText("library.namePlaceholder")}
                    />
                  </label>
                </div>
              ),
            },
          ]}
        />
      </DialogBody>
    </Dialog>
  );
}
