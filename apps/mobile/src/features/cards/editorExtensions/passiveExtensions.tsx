import {
  Cloud,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  HardDrive,
  PenTool,
  Presentation,
} from "lucide-react";
import { BUILTIN_CONTENT_RESOURCES } from "@tau/db-schema/content-resources";
import { defineElement, defineExtension, type ElementRenderProps } from "@tau/editor";
import {
  classifyAttachmentFile,
  describeAttachmentSource,
  formatAttachmentFileSize,
  isRemoteAttachmentUrl,
  type AttachmentFileCategory,
  type AttachmentTagSlot,
} from "@tau/shared/file-attachment";
import { cn } from "@tau/ui";
import {
  MobileMissingSyncedResourceCard,
  useMobileMissingSyncedResource,
} from "../../../components/editor/MissingSyncedResourceCard";
import { useMobileCardsI18n } from "../i18n";

/** 只读展示外部实体引用，不改变正文的保存或同步行为。 */
const referencePlaceholder = (type: "whiteboard" | "database", label: string) =>
  defineExtension({
    id: `host.${type}`,
    elements: [
      defineElement({
        type,
        dataVersion: 1,
        kind: "block",
        isVoid: true,
        render: ({ attributes, children }: ElementRenderProps) => (
          <div
            {...attributes}
            contentEditable={false}
            className="border-line-1 bg-surface text-ink-3 my-2 rounded-xl border border-dashed px-3 py-4 text-center text-xs"
          >
            {label}
            {children}
          </div>
        ),
      }),
    ],
  });

export const mobileWhiteboardExtension = referencePlaceholder(
  "whiteboard",
  "白板内容请在桌面端查看"
);
export const mobileDatabaseExtension = referencePlaceholder("database", "数据库内容请在桌面端查看");

type FileAttachmentElement = {
  type: "file-attachment";
  name?: string;
  fileName?: string;
  filePath?: string;
  localFilePath?: string;
  isLocal?: boolean;
  fileSize?: number;
  fileType?: string;
  url?: string;
  size?: number;
  children: unknown[];
};

const TAG_SLOT_CLASSES: Record<Exclude<AttachmentTagSlot, null>, string> = {
  1: "bg-tag-1-soft text-tag-1",
  2: "bg-tag-2-soft text-tag-2",
  3: "bg-tag-3-soft text-tag-3",
  4: "bg-tag-4-soft text-tag-4",
  5: "bg-tag-5-soft text-tag-5",
};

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

function readText(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number") {
    return String(value);
  }
  return fallback;
}

function MobileFileAttachmentView({ attributes, children, element }: ElementRenderProps) {
  const { t } = useMobileCardsI18n();
  const current = element as unknown as FileAttachmentElement;
  const name = readText(current.fileName ?? current.name, t("attachment.category.file"));
  const rawSource = current.localFilePath ?? current.filePath ?? current.url;
  const missing = useMobileMissingSyncedResource(rawSource, { checkOnMount: true });

  const classification = classifyAttachmentFile(name);
  const source = describeAttachmentSource(rawSource, current.isLocal);
  const isRemote = isRemoteAttachmentUrl(rawSource);
  const sizeText = formatAttachmentFileSize(current.fileSize ?? current.size);
  const categoryLabel = t(`attachment.category.${classification.category}`);
  const sourceLabel =
    source.kind === "library"
      ? t("attachment.source.library")
      : source.kind === "remote"
        ? source.detail
          ? `${t("attachment.source.remote")} · ${source.detail}`
          : t("attachment.source.remote")
        : source.kind === "local"
          ? source.detail
            ? `${t("attachment.source.local")} · ${source.detail}`
            : t("attachment.source.local")
          : null;
  const metaText = [categoryLabel, sizeText, sourceLabel].filter(Boolean).join(" · ");
  const tagClass =
    classification.tagSlot !== null
      ? TAG_SLOT_CLASSES[classification.tagSlot]
      : "bg-hover text-ink-2";

  return (
    <div {...attributes} contentEditable={false}>
      {missing.info ? (
        <MobileMissingSyncedResourceCard
          info={missing.info}
          kind="file"
          displayName={name}
          downloading={missing.downloading}
          error={missing.error}
          onDownload={() => void missing.download()}
        />
      ) : (
        <div
          className="border-line-1 bg-surface my-2 flex items-center gap-3 rounded-2xl border px-3.5 py-3 select-none"
          title={rawSource || name}
        >
          <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", tagClass)}>
            <CategoryIcon category={classification.category} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-ink-1 text-tau-body truncate leading-snug font-medium">{name}</div>
            <div className="text-ink-3 text-tau-sm mt-0.5 flex items-center gap-1.5 leading-snug">
              <span className="inline-flex shrink-0 items-center" aria-hidden="true">
                {isRemote ? (
                  <Cloud size={12} strokeWidth={1.8} />
                ) : (
                  <HardDrive size={12} strokeWidth={1.8} />
                )}
              </span>
              <span className="truncate">{metaText}</span>
            </div>
          </div>
          {classification.extension && (
            <span className="bg-hover text-ink-2 shrink-0 rounded-[5px] px-1.5 py-0.5 font-mono text-[11px] leading-none">
              {classification.extension}
            </span>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

export const mobileFileAttachmentExtension = defineExtension({
  id: "host.file-attachment",
  elements: [
    defineElement({
      type: "file-attachment",
      dataVersion: 1,
      resources: BUILTIN_CONTENT_RESOURCES["file-attachment"],
      kind: "block",
      isVoid: true,
      render: props => <MobileFileAttachmentView {...props} />,
    }),
  ],
});
