import { useEffect, useRef, useState } from "react";
import { useReadOnly } from "slate-react";
import {
  ArrowUpRight,
  Cloud,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  FolderOpen,
  HardDrive,
  Loader2,
  MoreHorizontal,
  PenTool,
  Presentation,
} from "lucide-react";
import { cn } from "@tau/ui";
import {
  useElementFrame,
  useNotifier,
  useTouchInteraction,
  type ElementRenderProps,
} from "@tau/editor/api";
import {
  classifyAttachmentFile,
  describeAttachmentSource,
  formatAttachmentFileSize,
  isRemoteAttachmentUrl,
  type AttachmentFileCategory,
  type AttachmentTagSlot,
} from "@tau/shared/file-attachment";
import { openFileWithDefaultApp, showInFolder } from "@/commands";
import { usePlatformLabels } from "@/platform/i18n";
import { remoteResourceToLocal } from "@/utils/resouce";
import { resolveLocalMediaPath } from "@/utils/localMediaPath";
import {
  MissingSyncedResourceCard,
  useMissingSyncedResource,
} from "@/components/MissingSyncedResourceCard";

import type { FileAttachmentElement } from "../../types";
import { fileAttachmentTranslator, useFileAttachmentI18n } from "../../i18n";

const TAG_SLOT_CLASSES: Record<Exclude<AttachmentTagSlot, null>, string> = {
  1: "bg-tag-1-soft text-tag-1",
  2: "bg-tag-2-soft text-tag-2",
  3: "bg-tag-3-soft text-tag-3",
  4: "bg-tag-4-soft text-tag-4",
  5: "bg-tag-5-soft text-tag-5",
};

const ICON_BUTTON_CLASS =
  "inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] border-none bg-transparent " +
  "text-ink-2 transition-colors duration-150 hover:bg-hover hover:text-ink-1 active:bg-press";

function CategoryIcon({ category }: { category: AttachmentFileCategory }) {
  const props = { size: 18, strokeWidth: 1.75, "aria-hidden": true as const };
  switch (category) {
    case "pdf":
    case "doc":
      return <FileText {...props} />;
    case "sheet":
      return <FileSpreadsheet {...props} />;
    case "slide":
      return <Presentation {...props} />;
    case "archive":
      return <FileArchive {...props} />;
    case "design":
      return <PenTool {...props} />;
    case "code":
      return <FileCode2 {...props} />;
    case "image":
      return <FileImage {...props} />;
    case "audio":
      return <FileAudio {...props} />;
    case "video":
      return <FileVideo {...props} />;
    default:
      return <File {...props} />;
  }
}

const FileAttachment = ({ element }: ElementRenderProps<FileAttachmentElement>) => {
  const { t } = useFileAttachmentI18n();
  const { revealInFileManagerLabel } = usePlatformLabels();
  const readOnly = useReadOnly();
  const touch = useTouchInteraction();
  const frame = useElementFrame();
  const notifier = useNotifier();
  const [phase, setPhase] = useState<"idle" | "download" | "action">("idle");
  const activeOperation = useRef<symbol | null>(null);

  const { fileName, filePath, isLocal, localFilePath = filePath, fileSize } = element;
  const rawPath = localFilePath || filePath;
  const missing = useMissingSyncedResource(rawPath, { checkOnMount: true });

  useEffect(() => {
    setPhase("idle");
    activeOperation.current = null;
    return () => {
      activeOperation.current = null;
    };
  }, [rawPath, fileName, element.uuid]);

  if (missing.info) {
    return (
      <MissingSyncedResourceCard
        info={missing.info}
        kind="file"
        displayName={fileName}
        downloading={missing.downloading}
        error={missing.error}
        onDownload={() => void missing.download()}
      />
    );
  }

  const classification = classifyAttachmentFile(fileName);
  const source = describeAttachmentSource(rawPath, isLocal);
  const isRemote = isRemoteAttachmentUrl(rawPath);
  const sizeText = formatAttachmentFileSize(fileSize);
  const displayName = fileName?.trim() || t("category.file");
  const categoryLabel = t(`category.${classification.category}`);
  const sourceLabel =
    source.kind === "library"
      ? t("source.library")
      : source.kind === "remote"
        ? source.detail
          ? `${t("source.remote")} · ${source.detail}`
          : t("source.remote")
        : source.kind === "local"
          ? source.detail
            ? `${t("source.local")} · ${source.detail}`
            : t("source.local")
          : null;
  const metaText = [categoryLabel, sizeText, sourceLabel].filter(Boolean).join(" · ");

  const runAction = async (action: "open" | "reveal") => {
    if (activeOperation.current) return;
    const operation = Symbol();
    activeOperation.current = operation;
    const isCurrent = () => activeOperation.current === operation;
    setPhase(isRemote ? "download" : "action");
    let failureKey:
      | "file.downloadFailed"
      | "file.missing"
      | "file.openFailed"
      | "file.revealFailed" = isRemote ? "file.downloadFailed" : "file.missing";
    try {
      const localPath = isRemote
        ? await remoteResourceToLocal(rawPath, fileName)
        : await resolveLocalMediaPath(rawPath);
      if (!isCurrent()) return;
      setPhase("action");
      failureKey = action === "open" ? "file.openFailed" : "file.revealFailed";
      if (action === "open") {
        const failure = await openFileWithDefaultApp(localPath);
        if (failure) throw new Error(failure);
      } else {
        await showInFolder(localPath);
      }
      if (isCurrent() && isRemote) {
        notifier.success(
          fileAttachmentTranslator.t(action === "open" ? "file.opened" : "file.revealed")
        );
      }
    } catch (error) {
      if (isCurrent()) {
        notifier.error(fileAttachmentTranslator.t(failureKey));
        console.error(error);
      }
    } finally {
      if (isCurrent()) {
        activeOperation.current = null;
        setPhase("idle");
      }
    }
  };

  const downloading = phase === "download";
  const pending = phase !== "idle";
  const selected = Boolean(frame?.selected);
  const tagClass =
    classification.tagSlot !== null
      ? TAG_SLOT_CLASSES[classification.tagSlot]
      : "bg-hover text-ink-2";

  return (
    <div
      aria-busy={pending}
      className={cn(
        "group/attachment relative my-1.5 flex select-none items-center gap-3 overflow-hidden",
        "border-line-1 bg-surface hover:bg-surface-hover rounded-[12px] border px-3.5 py-2.5",
        "transition-[background-color,border-color] duration-150",
        "hover:border-[color:color-mix(in_srgb,var(--tau-ink-3)_42%,var(--tau-line-1))]",
        downloading ? "cursor-progress" : (!touch || readOnly) && "cursor-pointer"
      )}
    >
      <button
        type="button"
        disabled={pending}
        aria-label={`${isRemote ? t("action.download") : t("action.open")} ${displayName}`}
        title={displayName}
        className="cursor-inherit focus-visible:outline-accent absolute inset-0 rounded-[inherit] border-none bg-transparent focus-visible:outline-2 focus-visible:outline-offset-[-3px]"
        onClick={() => {
          if (touch && !readOnly) frame?.select();
          else void runAction("open");
        }}
      />
      <span
        className={cn(
          "pointer-events-none relative grid size-10 shrink-0 place-items-center rounded-[10px]",
          tagClass
        )}
      >
        <CategoryIcon category={classification.category} />
      </span>

      <div className="pointer-events-none relative min-w-0 flex-1">
        <div className="text-ink-1 truncate text-[13.5px] leading-[1.4] font-medium">
          {displayName}
        </div>
        <div className="text-ink-3 mt-0.5 flex items-center gap-1.5 text-[12px] leading-[1.4]">
          <span className="inline-flex shrink-0 items-center" aria-hidden="true">
            {isRemote ? (
              <Cloud size={12} strokeWidth={1.8} />
            ) : (
              <HardDrive size={12} strokeWidth={1.8} />
            )}
          </span>
          <span className={cn("truncate", downloading && "text-accent-text")}>
            {downloading ? t("file.downloading") : metaText}
          </span>
        </div>
      </div>

      <div className="pointer-events-none relative grid h-8 shrink-0 items-center">
        <span
          className={cn(
            "text-accent-text col-start-1 row-start-1 inline-flex items-center justify-end gap-1.5 px-2 text-[12px] font-medium",
            !downloading && "invisible"
          )}
        >
          <Loader2 size={14} strokeWidth={2} className="animate-spin" aria-hidden="true" />
          <span>{t("file.downloadingShort")}</span>
        </span>
        <span
          className={cn(
            "text-ink-3 col-start-1 row-start-1 inline-flex items-center justify-end gap-1.5 px-1 text-[12px]",
            "group-hover/attachment:invisible group-focus-within/attachment:invisible",
            (downloading || touch || selected) && "invisible"
          )}
          aria-hidden="true"
        >
          {classification.extension && (
            <span className="bg-hover text-ink-2 rounded-[5px] px-1.5 py-0.5 font-mono text-[11px] leading-none">
              {classification.extension}
            </span>
          )}
          {isRemote ? (
            <Download size={14} strokeWidth={1.75} />
          ) : (
            <ArrowUpRight size={14} strokeWidth={1.75} />
          )}
        </span>

        <div
          data-attachment-control=""
          onMouseDown={event => event.stopPropagation()}
          className={cn(
            "invisible col-start-1 row-start-1 flex items-center justify-end gap-1 pl-2",
            !downloading && "group-hover/attachment:visible group-focus-within/attachment:visible",
            !downloading && (touch || selected) && "visible"
          )}
        >
          <button
            type="button"
            disabled={pending}
            aria-label={isRemote ? t("action.download") : t("action.open")}
            className="border-line-1 bg-surface text-ink-1 hover:bg-hover pointer-events-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-150"
            onClick={() => void runAction("open")}
          >
            {isRemote ? (
              <Download size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{isRemote ? t("action.download") : t("action.open")}</span>
          </button>
          <button
            type="button"
            disabled={pending}
            title={revealInFileManagerLabel}
            aria-label={revealInFileManagerLabel}
            className={cn("pointer-events-auto", ICON_BUTTON_CLASS)}
            onClick={() => void runAction("reveal")}
          >
            <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
          {!readOnly && !touch && frame && (
            <button
              type="button"
              title={t("action.more")}
              aria-label={t("action.more")}
              className={cn("pointer-events-auto", ICON_BUTTON_CLASS)}
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect();
                frame.openMenu({ x: rect.left, y: rect.bottom + 4 });
              }}
            >
              <MoreHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {downloading && (
        <div
          className="bg-accent-soft pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden"
          aria-hidden="true"
        >
          <div className="bg-accent h-full w-full animate-pulse" />
        </div>
      )}
    </div>
  );
};

export default FileAttachment;
