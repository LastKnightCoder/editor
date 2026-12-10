import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useEffect, useState, type MouseEvent } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  AudioLines,
  Check,
  FileText,
  FolderKanban,
  Globe,
  Image as ImageIcon,
  Info,
  ListChecks,
  Mic,
  MoreHorizontal,
  Play,
  Plug,
  Tag,
  Trash2,
  Video,
} from "lucide-react";
import { Button, Menu, cn, toast } from "@tau/ui";
import { SelectionCheckbox } from "@/features/shared/list/BatchControls";
import { useListI18n } from "@/features/shared/list/i18n";
import type { MediaNoteEntry, MediaWatchStatus } from "@/types/media-note";
import {
  formatMediaDuration,
  mediaSourceLabel,
  mediaProgressRatio,
  watchStatusLabel,
} from "../model";
import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import { requestVideoCoverExtraction, useCoverImageUrl, useAudioCardPeaks } from "../mediaCovers";
import type { MediaTranscribeTask } from "../transcribeQueue";
import { MEDIA_DRAG_MIME } from "./MediaNotesNav";

const STATUS_BADGE_CLASS: Record<MediaWatchStatus, string> = {
  unwatched: "bg-hover text-ink-2",
  watching: "bg-warn-soft text-warn",
  done: "bg-ok-soft text-ok",
  archived: "bg-info-soft text-info",
};

const SOURCE_ICON = {
  local: Video,
  remote: Globe,
  plugin: Plug,
  recording: Mic,
} as const;

function VideoCardCover({ item, hasTopOverlay }: { item: MediaNoteEntry; hasTopOverlay: boolean }) {
  const [imgFailed, setImgFailed] = useState(false);
  const resolvedCover = useCoverImageUrl(item.coverPath, item.coverRevision);
  const coverUrl = !imgFailed && resolvedCover ? resolvedCover : "";

  useEffect(() => {
    setImgFailed(false);
  }, [item.coverPath, item.coverRevision]);

  useEffect(() => {
    if (!item.coverPath && item.sourceKind === "local" && !item.sourceMissing) {
      requestVideoCoverExtraction(item);
    }
  }, [item]);

  if (coverUrl) {
    return (
      <img
        src={coverUrl}
        alt={item.title}
        loading="lazy"
        onError={() => setImgFailed(true)}
        className="h-full w-full object-cover"
      />
    );
  }

  return (
    <div
      className="text-ink-1 flex h-full w-full flex-col justify-between p-3"
      style={{
        background: `linear-gradient(${(item.id * 137) % 360}deg, var(--tau-info-soft), var(--tau-accent-soft))`,
      }}
    >
      <div className="truncate text-[10.5px] opacity-70">
        {hasTopOverlay ? "" : item.venue || mediaSourceLabel(item)}
      </div>
      {!hasTopOverlay && (
        <div className="line-clamp-2 pb-7 text-xs leading-snug font-semibold opacity-95">
          {item.title}
        </div>
      )}
    </div>
  );
}

function AudioCardFace({ item, ratio }: { item: MediaNoteEntry; ratio: number }) {
  const { ref, peaks } = useAudioCardPeaks(item);
  return (
    <div
      ref={ref}
      className="border-line-1 bg-surface flex h-full w-full flex-col justify-between border-b p-3"
    >
      <div className="text-ink-3 flex items-center justify-between text-[10.5px]">
        <span className="truncate">{item.venue || mediaNoteT("library.kind.audio")}</span>
        <span>
          {item.speakers.length > 0
            ? mediaNoteT("library.info.speakers", { value1: item.speakers.length })
            : mediaNoteT("library.info.singleTrack")}
        </span>
      </div>
      {peaks && peaks.length > 0 ? (
        <svg
          className="h-12 w-full"
          viewBox="0 0 100 48"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {peaks.map((v, idx) => {
            const step = 100 / peaks.length;
            const h = Math.max(4, Math.round(v * 40));
            const y = Math.round((48 - h) / 2);
            const passed = ratio > 0 && idx / peaks.length <= ratio;
            return (
              <rect
                key={idx}
                x={(idx * step + step * 0.16).toFixed(2)}
                y={y}
                width={Math.max(0.5, step * 0.66).toFixed(2)}
                height={h}
                rx={1}
                className={passed ? "fill-accent" : "fill-ink-3"}
                opacity={passed ? 0.92 : 0.38}
              />
            );
          })}
        </svg>
      ) : (
        <AudioLines className="text-ink-3 mx-auto size-9" strokeWidth={1.25} />
      )}
      <div className="h-5" />
    </div>
  );
}

function ItemRowMenu({
  entry,
  onOpen,
  onInfo,
  onTags,
  onLinkProject,
  onStatus,
  onDelete,
  onMultiSelect,
  onReextractCover,
  className,
}: {
  entry: MediaNoteEntry;
  onOpen: () => void;
  onInfo: () => void;
  onTags: (anchor: HTMLElement) => void;
  onLinkProject: () => void;
  onStatus: (status: MediaWatchStatus | "unarchive") => void;
  onDelete: () => void;
  onMultiSelect?: () => void;
  onReextractCover?: () => void;
  className?: string;
}) {
  useMediaNoteI18n();
  const { t: tList } = useListI18n();
  const archived = entry.watchStatus === "archived";
  return (
    <Menu
      align="end"
      trigger={
        <button
          type="button"
          aria-label={mediaNoteT("library.menu.more")}
          onClick={e => e.stopPropagation()}
          className={cn(
            "border-line-1 bg-surface text-ink-2 hover:bg-surface-hover hover:text-ink-1 grid size-6 cursor-pointer place-items-center rounded-tau-sm border transition-opacity",
            className
          )}
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      }
    >
      <Menu.Item icon={<Play className="size-3.5" />} onSelect={onOpen}>
        {mediaNoteT("library.menu.open")}
      </Menu.Item>
      <Menu.Item icon={<Info className="size-3.5" />} onSelect={onInfo}>
        {mediaNoteT("library.menu.info")}
      </Menu.Item>
      {onReextractCover &&
        entry.kind === "video" &&
        entry.sourceKind === "local" &&
        !entry.sourceMissing && (
          <Menu.Item icon={<ImageIcon className="size-3.5" />} onSelect={onReextractCover}>
            {mediaNoteT("library.cover.reextract")}
          </Menu.Item>
        )}
      <Menu.Item
        icon={<Tag className="size-3.5" />}
        onSelect={() => onTags(document.activeElement as HTMLElement)}
      >
        {mediaNoteT("library.tags.manage")}
      </Menu.Item>
      <Menu.Item icon={<FolderKanban className="size-3.5" />} onSelect={onLinkProject}>
        {mediaNoteT("library.menu.link")}
      </Menu.Item>
      <Menu.Separator />
      <Menu.Item icon={<Check className="size-3.5" />} onSelect={() => onStatus("done")}>
        {mediaNoteT("library.status.mark")}
        {watchStatusLabel("done", entry.kind)}
      </Menu.Item>
      <Menu.Item
        icon={archived ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
        onSelect={() => onStatus(archived ? "unarchive" : "archived")}
      >
        {archived ? mediaNoteT("library.status.unarchive") : mediaNoteT("library.status.archived")}
      </Menu.Item>
      {onMultiSelect && (
        <Menu.Item icon={<ListChecks className="size-3.5" />} onSelect={onMultiSelect}>
          {tList("batch.multiSelect")}
        </Menu.Item>
      )}
      <Menu.Separator />
      <Menu.Item icon={<Trash2 className="size-3.5" />} danger onSelect={onDelete}>
        {mediaNoteT("library.delete.menu")}
      </Menu.Item>
    </Menu>
  );
}

export function ContinueStrip({
  items,
  onOpen,
}: {
  items: MediaNoteEntry[];
  onOpen: (entry: MediaNoteEntry) => void;
}) {
  useMediaNoteI18n();
  if (items.length === 0) return null;
  return (
    <section className="mb-5">
      <div className="text-ink-3 mb-2 flex items-center justify-between text-[11.5px] font-medium">
        <span>{mediaNoteT("library.continue.title")}</span>
        <span>{mediaNoteT("library.continue.hint")}</span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {items.map(item => {
          const ratio = mediaProgressRatio(item);
          const pct = Math.round(ratio * 100);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onOpen(item)}
              className="border-line-1 bg-surface hover:bg-surface-hover rounded-tau-md flex cursor-pointer items-center gap-2.5 border px-2.5 py-2 text-left transition-colors"
            >
              <div
                className="grid h-9 w-14 shrink-0 place-items-center rounded-[6px]"
                style={
                  item.kind === "video"
                    ? { background: "var(--tau-info-soft)", color: "var(--tau-info)" }
                    : { background: "var(--tau-accent-soft)", color: "var(--tau-accent-text)" }
                }
              >
                {item.kind === "video" ? (
                  <Play className="size-3.5 fill-current" />
                ) : (
                  <AudioLines className="size-3.5" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-ink-1 truncate text-xs font-medium">{item.title}</div>
                <div className="text-ink-3 mt-0.5 flex items-center gap-1.5 text-[11px] tabular-nums">
                  <span>
                    {formatMediaDuration(item.lastPositionMs)} /{" "}
                    {formatMediaDuration(item.durationMs)}
                  </span>
                  {pct > 0 && <span>· {pct}%</span>}
                </div>
                <div className="bg-track mt-1 h-[3px] overflow-hidden rounded-full">
                  <div className="bg-accent h-full rounded-full" style={{ width: `${pct}%` }} />
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function MediaCardGrid({
  items,
  selecting,
  selectedKeys,
  transcribeTasks = {},
  disabledPluginKeys,
  onToggleSelect,
  onEnterSelect,
  onOpen,
  onInfo,
  onTags,
  onLinkProject,
  onStatus,
  onDelete,
  onCancelTranscribe,
  onRetryTranscribe,
  onOpenPlugins,
}: {
  items: MediaNoteEntry[];
  selecting: boolean;
  selectedKeys: ReadonlySet<string>;
  transcribeTasks?: Record<string, MediaTranscribeTask>;
  disabledPluginKeys?: ReadonlySet<string>;
  onToggleSelect: (key: string, shiftKey: boolean) => void;
  onEnterSelect?: (key: string) => void;
  onOpen: (entry: MediaNoteEntry) => void;
  onInfo: (entry: MediaNoteEntry) => void;
  onTags: (entry: MediaNoteEntry, anchor: HTMLElement) => void;
  onLinkProject: (entry: MediaNoteEntry) => void;
  onStatus: (entry: MediaNoteEntry, status: MediaWatchStatus | "unarchive") => void;
  onDelete: (entry: MediaNoteEntry) => void;
  onCancelTranscribe?: (key: string) => void;
  onRetryTranscribe?: (entry: MediaNoteEntry) => void;
  onOpenPlugins?: () => void;
}) {
  useMediaNoteI18n();
  const { databaseName, connectionId } = useMediaNoteCommands();

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
      {items.map(item => {
        const selected = selectedKeys.has(item.key);
        const ratio = mediaProgressRatio(item);
        const pct = Math.round(ratio * 100);
        const SrcIcon = SOURCE_ICON[item.sourceKind];
        const trTask = transcribeTasks[item.key];
        const pluginDisabled = Boolean(disabledPluginKeys?.has(item.key));

        const handleCardClick = (e: MouseEvent) => {
          if (selecting || e.metaKey || e.ctrlKey || e.shiftKey) {
            e.preventDefault();
            onToggleSelect(item.key, e.shiftKey);
            return;
          }
          onOpen(item);
        };

        return (
          <article
            key={item.key}
            tabIndex={0}
            aria-selected={selecting ? selected : undefined}
            draggable={!selecting}
            onDragStart={e => {
              if (selecting) {
                e.preventDefault();
                return;
              }
              e.dataTransfer.setData(
                MEDIA_DRAG_MIME,
                JSON.stringify({ kind: item.kind, id: item.id, databaseName, connectionId })
              );
            }}
            onClick={handleCardClick}
            onKeyDown={e => {
              if (e.key === "Enter" && e.target === e.currentTarget) {
                if (selecting) onToggleSelect(item.key, false);
                else onOpen(item);
              }
            }}
            className={cn(
              "group border-line-1 bg-surface hover:border-line-2 relative cursor-pointer overflow-hidden rounded-tau-lg border outline-none transition-all focus-visible:shadow-[var(--tau-focus-ring)]",
              selected && "border-accent shadow-[0_0_0_1px_var(--tau-accent)]"
            )}
          >
            <div className="relative aspect-video overflow-hidden">
              {item.kind === "video" ? (
                <VideoCardCover item={item} hasTopOverlay={Boolean(trTask)} />
              ) : (
                <AudioCardFace item={item} ratio={ratio} />
              )}

              {trTask ? (
                <div
                  onClick={e => e.stopPropagation()}
                  className={cn(
                    "border-line-1 bg-surface absolute top-2 right-2 left-2 z-20 flex flex-col gap-1 rounded-[7px] border px-2 py-1.5 text-[11px] shadow-sm",
                    trTask.status === "failed" && "border-danger/50"
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "font-medium",
                        trTask.status === "running"
                          ? "text-info"
                          : trTask.status === "failed"
                            ? "text-danger"
                            : "text-ink-2"
                      )}
                    >
                      {trTask.status === "running"
                        ? mediaNoteT("library.transcribe.runningPct", { pct: trTask.progress })
                        : trTask.status === "queued"
                          ? mediaNoteT("library.transcribe.queued")
                          : mediaNoteT("library.transcribe.failed")}
                    </span>
                    {trTask.status === "failed" ? (
                      <button
                        type="button"
                        onClick={() => onRetryTranscribe?.(item)}
                        className="border-line-1 bg-surface hover:bg-hover text-ink-1 cursor-pointer rounded border px-1.5 py-0.5 text-[10.5px]"
                      >
                        {mediaNoteT("library.transcribe.retry")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onCancelTranscribe?.(trTask.key)}
                        className="text-ink-3 hover:text-ink-1 cursor-pointer text-[10.5px]"
                      >
                        {mediaNoteT("library.transcribe.cancel")}
                      </button>
                    )}
                  </div>
                  {trTask.status === "running" && (
                    <div className="bg-track h-[3px] overflow-hidden rounded-full">
                      <div className="bg-info h-full" style={{ width: `${trTask.progress}%` }} />
                    </div>
                  )}
                  {trTask.status === "failed" && trTask.error && (
                    <div className="text-ink-2 truncate text-[10.5px]" title={trTask.error}>
                      {trTask.error}
                    </div>
                  )}
                </div>
              ) : item.sourceMissing ? (
                <span className="bg-danger-soft text-danger absolute top-2 left-2 inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[10.5px] font-medium">
                  <AlertTriangle className="size-3" />
                  {mediaNoteT("library.info.missingBadge")}
                </span>
              ) : pluginDisabled ? (
                <span className="bg-warn-soft text-warn absolute top-2 left-2 inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[10.5px] font-medium">
                  <Plug className="size-3" />
                  {mediaNoteT("library.plugin.disabledBadge")}
                </span>
              ) : item.watchStatus === "done" ? (
                <span className="bg-ok-soft text-ok absolute top-2 left-2 rounded-[5px] px-1.5 py-0.5 text-[10.5px] font-medium">
                  {watchStatusLabel("done", item.kind)}
                </span>
              ) : null}

              <span
                className={cn(
                  "absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[10.5px]",
                  item.kind === "video"
                    ? "bg-surface text-ink-2"
                    : "border-line-1 bg-surface text-ink-2 border"
                )}
              >
                <SrcIcon className="size-3" />
                {mediaSourceLabel(item)}
              </span>

              <span
                className={cn(
                  "absolute right-2 bottom-2 rounded-[5px] px-1.5 py-0.5 text-[10.5px] tabular-nums",
                  item.kind === "video"
                    ? "bg-surface text-ink-2"
                    : "border-line-1 bg-surface text-ink-2 border"
                )}
              >
                {formatMediaDuration(item.durationMs)}
              </span>

              {selecting ? (
                <SelectionCheckbox
                  checked={selected}
                  onCover
                  label={item.title}
                  onClick={e => {
                    e.stopPropagation();
                    onToggleSelect(item.key, e.shiftKey);
                  }}
                  className="absolute top-1.5 right-1.5 z-30"
                />
              ) : (
                <div className="absolute top-1.5 right-1.5 z-10">
                  <ItemRowMenu
                    entry={item}
                    onOpen={() => onOpen(item)}
                    onInfo={() => onInfo(item)}
                    onTags={anchor => onTags(item, anchor)}
                    onLinkProject={() => onLinkProject(item)}
                    onStatus={st => onStatus(item, st)}
                    onDelete={() => onDelete(item)}
                    onMultiSelect={onEnterSelect ? () => onEnterSelect(item.key) : undefined}
                    onReextractCover={() => {
                      requestVideoCoverExtraction(item, {
                        force: true,
                        onDone: () => toast.success(mediaNoteT("library.cover.updated")),
                      });
                    }}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 has-[[aria-expanded=true]]:opacity-100"
                  />
                </div>
              )}

              {pct > 0 && (
                <div className="bg-track absolute right-0 bottom-0 left-0 h-[3px]">
                  <div className="bg-accent h-full" style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>

            <div className="px-3 py-2.5">
              <h4 className="text-ink-1 m-0 line-clamp-2 min-h-[36px] text-[13px] leading-snug font-medium">
                {item.title}
              </h4>
              <div className="text-ink-3 mt-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                <span className="truncate">
                  {item.author || item.venue || mediaSourceLabel(item)}
                </span>
                <span className="inline-flex shrink-0 items-center gap-2 tabular-nums">
                  {item.linkedProjects.length > 0 && (
                    <span
                      className="inline-flex items-center gap-0.5"
                      title={mediaNoteT("library.link.linked")}
                    >
                      <FolderKanban className="size-3" />
                      {item.linkedProjects.length}
                    </span>
                  )}
                  <span
                    className="inline-flex items-center gap-0.5"
                    title={mediaNoteT("library.info.noteCount")}
                  >
                    <FileText className="size-3" />
                    {item.noteCount}
                  </span>
                </span>
              </div>
              {(pluginDisabled || item.sourceMissing) && (
                <div
                  onClick={e => e.stopPropagation()}
                  className="border-line-1 mt-2 flex items-center justify-between gap-2 border-t pt-2"
                >
                  <span
                    className={cn("text-[11px]", item.sourceMissing ? "text-danger" : "text-warn")}
                  >
                    {item.sourceMissing
                      ? mediaNoteT("library.info.missingBadge")
                      : mediaNoteT("library.plugin.disabledBadge")}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => (item.sourceMissing ? onInfo(item) : onOpenPlugins?.())}
                  >
                    {item.sourceMissing
                      ? mediaNoteT("library.action.relinkFile")
                      : mediaNoteT("library.plugin.enableAction")}
                  </Button>
                </div>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}

const MEDIA_COLS =
  "grid grid-cols-[minmax(220px,2.4fr)_86px_68px_88px_minmax(100px,1.2fr)_78px_46px_32px] items-center gap-3";
const MEDIA_COLS_SELECT =
  "grid grid-cols-[24px_minmax(220px,2.4fr)_86px_68px_88px_minmax(100px,1.2fr)_78px_46px_32px] items-center gap-3";

export function MediaListTable({
  items,
  selecting,
  selectedKeys,
  transcribeTasks = {},
  disabledPluginKeys,
  onToggleAll,
  onToggleSelect,
  onEnterSelect,
  onOpen,
  onInfo,
  onTags,
  onLinkProject,
  onStatus,
  onDelete,
  onRetryTranscribe,
  onCancelTranscribe,
}: {
  items: MediaNoteEntry[];
  selecting: boolean;
  selectedKeys: ReadonlySet<string>;
  transcribeTasks?: Record<string, MediaTranscribeTask>;
  disabledPluginKeys?: ReadonlySet<string>;
  onToggleAll: () => void;
  onToggleSelect: (key: string, shiftKey: boolean) => void;
  onEnterSelect?: (key: string) => void;
  onOpen: (entry: MediaNoteEntry) => void;
  onInfo: (entry: MediaNoteEntry) => void;
  onTags: (entry: MediaNoteEntry, anchor: HTMLElement) => void;
  onLinkProject: (entry: MediaNoteEntry) => void;
  onStatus: (entry: MediaNoteEntry, status: MediaWatchStatus | "unarchive") => void;
  onDelete: (entry: MediaNoteEntry) => void;
  onRetryTranscribe?: (entry: MediaNoteEntry) => void;
  onCancelTranscribe?: (key: string) => void;
}) {
  useMediaNoteI18n();
  const colsClass = selecting ? MEDIA_COLS_SELECT : MEDIA_COLS;
  const allSelected = selecting && items.length > 0 && items.every(i => selectedKeys.has(i.key));
  const someSelected = selecting && !allSelected && items.some(i => selectedKeys.has(i.key));

  return (
    <div className="-mx-3 overflow-x-auto">
      <div className="min-w-[740px]">
        <div
          className={cn(
            colsClass,
            "bg-surface text-ink-3 sticky top-0 z-[2] h-8 px-3 text-[11.5px] font-medium shadow-[0_1px_0_var(--tau-line-2)]"
          )}
        >
          {selecting && (
            <SelectionCheckbox
              checked={allSelected}
              indeterminate={someSelected}
              onClick={onToggleAll}
              className="-ml-1"
            />
          )}
          <span>{mediaNoteT("library.info.name")}</span>
          <span>{mediaNoteT("library.source.label")}</span>
          <span>{mediaNoteT("library.duration.label")}</span>
          <span>{mediaNoteT("library.progress.label")}</span>
          <span>{mediaNoteT("library.tags.label")}</span>
          <span>{mediaNoteT("library.status.label")}</span>
          <span>{mediaNoteT("library.notes.label")}</span>
          <span />
        </div>
        {/* 行间保留 5px 留白，避免连续选中行底色粘连 */}
        <div className="mt-1.5 flex flex-col gap-[5px]">
          {items.map(item => {
            const selected = selectedKeys.has(item.key);
            const pct = Math.round(mediaProgressRatio(item) * 100);
            const trTask = transcribeTasks[item.key];
            const pluginDisabled = Boolean(disabledPluginKeys?.has(item.key));
            return (
              <div
                key={item.key}
                tabIndex={0}
                aria-selected={selecting ? selected : undefined}
                onClick={e => {
                  if (selecting || e.metaKey || e.ctrlKey || e.shiftKey) {
                    e.preventDefault();
                    onToggleSelect(item.key, e.shiftKey);
                    return;
                  }
                  onOpen(item);
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" && e.target === e.currentTarget) {
                    if (selecting) onToggleSelect(item.key, false);
                    else onOpen(item);
                  }
                }}
                className={cn(
                  colsClass,
                  "group cursor-pointer rounded-[var(--tau-radius-md)] px-3 py-2 text-xs outline-none transition-[background-color,box-shadow] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]",
                  selected
                    ? "bg-selected shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--tau-accent)_22%,transparent)]"
                    : "hover:bg-hover"
                )}
              >
                {selecting && (
                  <SelectionCheckbox
                    checked={selected}
                    label={item.title}
                    onClick={e => {
                      e.stopPropagation();
                      onToggleSelect(item.key, e.shiftKey);
                    }}
                    className="-ml-1"
                  />
                )}
                <div className="flex min-w-0 items-center gap-2">
                  <span className="border-line-1 bg-surface text-ink-2 grid size-6 shrink-0 place-items-center rounded-[6px] border">
                    {item.kind === "video" ? (
                      <Video className="size-3.5" />
                    ) : (
                      <AudioLines className="size-3.5" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-ink-1 truncate font-medium">{item.title}</div>
                    <div className="text-ink-3 truncate text-[11px]">
                      {trTask?.status === "running" ? (
                        <span className="text-info font-medium">
                          {mediaNoteT("library.transcribe.runningPct", { pct: trTask.progress })}
                        </span>
                      ) : trTask?.status === "queued" ? (
                        <span className="text-ink-2">
                          {mediaNoteT("library.transcribe.queued")}
                        </span>
                      ) : trTask?.status === "failed" ? (
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            onRetryTranscribe?.(item);
                          }}
                          className="text-danger cursor-pointer font-medium underline"
                        >
                          {mediaNoteT("library.transcribe.failed")} ·{" "}
                          {mediaNoteT("library.transcribe.retry")}
                        </button>
                      ) : item.sourceMissing ? (
                        <span className="text-danger font-medium">
                          {mediaNoteT("library.info.missingBadge")}
                        </span>
                      ) : pluginDisabled ? (
                        <span className="text-warn font-medium">
                          {mediaNoteT("library.plugin.disabledBadge")}
                        </span>
                      ) : (
                        item.author || item.venue || "—"
                      )}
                      {trTask && trTask.status !== "failed" && (
                        <button
                          type="button"
                          onClick={event => {
                            event.stopPropagation();
                            onCancelTranscribe?.(trTask.key);
                          }}
                          className="text-ink-3 hover:text-ink-1 ml-2 cursor-pointer"
                        >
                          {mediaNoteT("library.transcribe.cancel")}
                        </button>
                      )}
                      {item.linkedProjects.length > 0 &&
                        mediaNoteT("library.link.projectCount", {
                          value1: item.linkedProjects.length,
                        })}
                    </div>
                  </div>
                </div>
                <span className="text-ink-2 truncate whitespace-nowrap">
                  {mediaSourceLabel(item)}
                </span>
                <span className="text-ink-2 whitespace-nowrap tabular-nums">
                  {formatMediaDuration(item.durationMs)}
                </span>
                <div>
                  <div className="text-ink-3 text-[11px] tabular-nums">{pct}%</div>
                  <div className="bg-track mt-0.5 h-[3px] overflow-hidden rounded-full">
                    <div className="bg-accent h-full rounded-full" style={{ width: `${pct}%` }} />
                  </div>
                </div>
                <div className="flex min-w-0 items-center gap-1 overflow-hidden">
                  {item.tags.slice(0, 2).map(tag => (
                    <span
                      key={tag}
                      className="bg-hover text-ink-2 max-w-[110px] truncate rounded-[5px] px-1.5 py-0.5 text-[11px]"
                    >
                      {tag}
                    </span>
                  ))}
                  {item.tags.length > 2 && (
                    <span className="bg-hover text-ink-3 shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px]">
                      +{item.tags.length - 2}
                    </span>
                  )}
                  {item.tags.length === 0 && <span className="text-ink-3">—</span>}
                </div>
                <div className="whitespace-nowrap">
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
                      STATUS_BADGE_CLASS[item.watchStatus]
                    )}
                  >
                    {watchStatusLabel(item.watchStatus, item.kind)}
                  </span>
                </div>
                <span className="text-ink-2 tabular-nums">{item.noteCount}</span>
                <div className="flex justify-end">
                  {!selecting && (
                    <ItemRowMenu
                      entry={item}
                      onOpen={() => onOpen(item)}
                      onInfo={() => onInfo(item)}
                      onTags={anchor => onTags(item, anchor)}
                      onLinkProject={() => onLinkProject(item)}
                      onStatus={st => onStatus(item, st)}
                      onDelete={() => onDelete(item)}
                      onMultiSelect={onEnterSelect ? () => onEnterSelect(item.key) : undefined}
                      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 has-[[aria-expanded=true]]:opacity-100"
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
