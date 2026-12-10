/**
 * PDF 列表条目：封面格、「最近打开」续读卡、列表排布（行式，点列头排序），以及共用的操作菜单。
 * 多选：常态零占位（无勾选框与空列）；显式进入或 ⌘/Ctrl、Shift 点选后切入多选态，封面右上角与列表左侧显示无白底勾选框。
 */

import { pdfText, pdfValue, pdfFormat, usePdfI18n } from "../i18n";
import { useState, type MouseEvent, type ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  BookOpen,
  CloudUpload,
  Copy,
  FolderOpen,
  FolderSearch,
  Info,
  Link2,
  ListChecks,
  MoreHorizontal,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { IconButton, Menu, cn } from "@tau/ui";
import { SelectionCheckbox } from "@/features/shared/list/BatchControls";
import { useListI18n } from "@/features/shared/list/i18n";
import type { PdfReadingStatus } from "@/types";
import {
  entryFormat,
  entrySelectionKey,
  isEbookEntry,
  tagLeaf,
  type PdfEntry,
  type PdfIndexState,
  type PdfSort,
  type PdfTagNode,
} from "../model";
import { ebookText, useEbookI18n } from "@/features/ebooks/i18n";
import { PdfCover } from "./PdfCover";
import { PdfTagPicker } from "./PdfTagPicker";
import { STATUS_DOT, tagTone } from "./pdfMetaStyles";

export interface PdfItemActions {
  onOpen(entry: PdfEntry): void;
  onInfo(entry: PdfEntry): void;
  onUpload?(entry: PdfEntry): void;
  onCopyLink(entry: PdfEntry): void;
  onReveal(entry: PdfEntry): void;
  onBuildIndex(entry: PdfEntry): void;
  onRelocate(entry: PdfEntry): void;
  onDelete(entry: PdfEntry): void;
  onSetStatus(entry: PdfEntry, status: PdfReadingStatus | "unarchive"): void;
  onToggleTag(entry: PdfEntry, tag: string, add: boolean): void;
  onCopyBibtex(entry: PdfEntry): void;
}

/** 多选：selecting 控制常态零占位与多选态切换；onToggle 接收事件以区分 Shift 区间 */
export interface PdfSelection {
  selecting?: boolean;
  selected: ReadonlySet<string | number>;
  onToggle(entry: PdfEntry, event: Pick<MouseEvent, "shiftKey">): void;
  onEnterWith?(entry: PdfEntry): void;
  onToggleAll?(): void;
}

const isEntrySelected = (selection: PdfSelection, entry: PdfEntry) =>
  selection.selected.has(entrySelectionKey(entry)) || selection.selected.has(entry.id);

const isSelectingMode = (selection: PdfSelection) =>
  Boolean(selection.selecting || selection.selected.size > 0);

const MANUAL_STATUSES = ["unread", "reading", "done"] as const;

function MenuIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-[15px] shrink-0" strokeWidth={1.75} />;
}

/** 菜单项按渲染函数直接返回 Menu 子项（组件库按声明树解析键盘导航） */
function menuItems(
  entry: PdfEntry,
  actions: PdfItemActions,
  onOpenTags: () => void,
  multiSelect?: { label: string; onSelect(): void }
) {
  const archived = entry.status === "archived";
  return (
    <>
      {entry.fileMissing ? (
        <Menu.Item
          icon={<MenuIcon icon={FolderSearch} />}
          onSelect={() => actions.onRelocate(entry)}
        >
          {pdfText("file.relocate")}
        </Menu.Item>
      ) : (
        <Menu.Item icon={<MenuIcon icon={BookOpen} />} onSelect={() => actions.onOpen(entry)}>
          {pdfText("action.open")}
        </Menu.Item>
      )}
      <Menu.Item icon={<MenuIcon icon={Info} />} onSelect={() => actions.onInfo(entry)}>
        {isEbookEntry(entry) ? ebookText("info.menu") : pdfText("info.menu")}
      </Menu.Item>
      <Menu.Item icon={<MenuIcon icon={TagIcon} />} onSelect={onOpenTags}>
        {pdfText("batch.tag")}
      </Menu.Item>
      <Menu.Separator />
      <Menu.RadioGroup
        value={archived ? "" : entry.status}
        onValueChange={value => actions.onSetStatus(entry, value as PdfReadingStatus)}
      >
        {MANUAL_STATUSES.map(status => (
          <Menu.RadioItem key={status} value={status}>
            {pdfText(`status.mark.${status}`)}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
      <Menu.Item
        icon={<MenuIcon icon={archived ? ArchiveRestore : Archive} />}
        onSelect={() => actions.onSetStatus(entry, archived ? "unarchive" : "archived")}
      >
        {archived ? pdfText("status.unarchive") : pdfText("status.archive")}
      </Menu.Item>
      <Menu.Separator />
      {entry.isLocal && !entry.fileMissing && (
        <>
          {actions.onUpload && (
            <Menu.Item
              icon={<MenuIcon icon={CloudUpload} />}
              onSelect={() => actions.onUpload?.(entry)}
            >
              {pdfText("file.upload")}
            </Menu.Item>
          )}
          <Menu.Item icon={<MenuIcon icon={FolderOpen} />} onSelect={() => actions.onReveal(entry)}>
            {pdfText("file.reveal")}
          </Menu.Item>
        </>
      )}
      {!entry.isLocal && (
        <Menu.Item icon={<MenuIcon icon={Link2} />} onSelect={() => actions.onCopyLink(entry)}>
          {pdfText("file.copyLink")}
        </Menu.Item>
      )}
      {(entry.index === "none" || entry.index === "failed") && !entry.fileMissing && (
        <Menu.Item icon={<MenuIcon icon={Sparkles} />} onSelect={() => actions.onBuildIndex(entry)}>
          {entry.index === "failed" ? pdfText("index.rebuild") : pdfText("index.build")}
        </Menu.Item>
      )}
      {!isEbookEntry(entry) && (
        <Menu.Item icon={<MenuIcon icon={Copy} />} onSelect={() => actions.onCopyBibtex(entry)}>
          {pdfText("bib.copy")}
        </Menu.Item>
      )}
      {multiSelect && (
        <Menu.Item icon={<MenuIcon icon={ListChecks} />} onSelect={multiSelect.onSelect}>
          {multiSelect.label}
        </Menu.Item>
      )}
      <Menu.Separator />
      <Menu.Item danger icon={<MenuIcon icon={Trash2} />} onSelect={() => actions.onDelete(entry)}>
        {pdfText("action.delete")}
      </Menu.Item>
    </>
  );
}

function MoreMenu({
  entry,
  actions,
  tree,
  onMultiSelect,
  className,
}: {
  entry: PdfEntry;
  actions: PdfItemActions;
  tree: PdfTagNode[];
  onMultiSelect?: () => void;
  className?: string;
}) {
  usePdfI18n();
  const { t: tList } = useListI18n();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [tagsOpen, setTagsOpen] = useState(false);

  return (
    <div className={cn(className, tagsOpen && "opacity-100")} onClick={e => e.stopPropagation()}>
      <Menu
        align="end"
        trigger={
          <IconButton
            ref={setAnchor}
            title={pdfText("action.moreActions")}
            className="bg-surface shadow-lift enabled:hover:bg-surface-hover size-[26px] rounded-[8px]"
          >
            <MoreHorizontal className="size-[14px]" strokeWidth={1.75} />
          </IconButton>
        }
      >
        {menuItems(
          entry,
          actions,
          () => setTagsOpen(true),
          onMultiSelect ? { label: tList("batch.multiSelect"), onSelect: onMultiSelect } : undefined
        )}
      </Menu>
      <PdfTagPicker
        anchor={anchor}
        open={tagsOpen}
        onOpenChange={setTagsOpen}
        placement="bottom-end"
        entries={[entry]}
        tree={tree}
        onToggle={(tag, add) => actions.onToggleTag(entry, tag, add)}
      />
    </div>
  );
}

/** 点击：多选中或带修饰键时只切换勾选；文件丢失时改为重新定位 */
function activate(
  entry: PdfEntry,
  actions: PdfItemActions,
  selection: PdfSelection,
  event: MouseEvent
) {
  if (isSelectingMode(selection) || event.metaKey || event.ctrlKey || event.shiftKey) {
    event.preventDefault();
    selection.onToggle(entry, event);
    return;
  }
  if (entry.fileMissing) actions.onRelocate(entry);
  else actions.onOpen(entry);
}

const progress = (entry: PdfEntry) => {
  if (isEbookEntry(entry)) {
    return typeof entry.progress === "number" && entry.progress > 0
      ? Math.min(100, Math.round(entry.progress * 100))
      : null;
  }
  return entry.lastPage && entry.pageCount
    ? Math.min(100, Math.round((entry.lastPage / entry.pageCount) * 100))
    : null;
};

/** 轻克制格式微标（PDF / EPUB） */
function FormatMicroBadge({ entry }: { entry: PdfEntry }) {
  const format = entryFormat(entry);
  const ebook = isEbookEntry(entry);
  return (
    <span
      className={cn(
        "shrink-0 rounded-[4px] px-1 py-px text-[10px] leading-[1.3] font-medium tracking-[0.03em] uppercase",
        ebook ? "bg-accent-soft text-accent-text" : "bg-tag-2-soft text-tag-2"
      )}
    >
      {format}
    </span>
  );
}

/** 条目信息行：格式微标 + 进度或页数/章节数 · 标注数；文件丢失时给出提示 */
export function Meta({ entry }: { entry: PdfEntry }) {
  usePdfI18n();
  useEbookI18n();

  if (entry.fileMissing)
    return (
      <>
        <FormatMicroBadge entry={entry} />
        <span className="text-danger truncate">{pdfText("file.missingAction")}</span>
      </>
    );
  const percent = entry.status === "reading" ? progress(entry) : null;
  const ebook = isEbookEntry(entry);
  const unitText = ebook
    ? entry.chapterCount
      ? ebookText("reader.chaptersUnit", { count: entry.chapterCount })
      : null
    : entry.pageCount
      ? pdfText("file.pages", { count: pdfValue(entry.pageCount) })
      : null;

  return (
    <>
      <FormatMicroBadge entry={entry} />
      {percent != null ? (
        <span className="shrink-0">
          {pdfText("reading.percent", { percent: pdfValue(percent) })}
        </span>
      ) : unitText ? (
        <span className="truncate">{unitText}</span>
      ) : null}
      {entry.annotationCount > 0 && (
        <span className="shrink-0">
          {pdfText("file.annotations", { count: pdfValue(entry.annotationCount) })}
        </span>
      )}
      {percent == null && !unitText && entry.annotationCount === 0 && (
        <span className="truncate">
          {pdfText("file.addedAt", { date: pdfFormat.day(entry.addedAt) })}
        </span>
      )}
    </>
  );
}

export function CoverTile({
  entry,
  actions,
  selection,
  tree,
}: {
  entry: PdfEntry;
  actions: PdfItemActions;
  selection: PdfSelection;
  tree: PdfTagNode[];
}) {
  usePdfI18n();
  const selected = isEntrySelected(selection, entry);
  const selecting = isSelectingMode(selection);

  return (
    <article
      tabIndex={0}
      aria-selected={selecting ? selected : undefined}
      onClick={e => activate(entry, actions, selection, e)}
      onKeyDown={e => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          if (selecting) selection.onToggle(entry, { shiftKey: false });
          else if (entry.fileMissing) actions.onRelocate(entry);
          else actions.onOpen(entry);
        }
      }}
      className="group relative min-w-0 cursor-pointer outline-none"
    >
      <PdfCover
        entry={entry}
        className={cn(
          "ease-tau-out group-hover:shadow-lift w-full transition-shadow duration-150 group-focus-visible:shadow-[var(--tau-focus-ring)]",
          selected && "shadow-[0_0_0_2px_var(--tau-accent),var(--tau-shadow-card)]"
        )}
      />
      {selecting ? (
        <SelectionCheckbox
          checked={selected}
          onCover
          label={pdfText("select.item", { title: entry.title })}
          onClick={e => {
            e.stopPropagation();
            selection.onToggle(entry, e);
          }}
          className="absolute top-1.5 right-1.5 z-[1]"
        />
      ) : (
        <MoreMenu
          entry={entry}
          actions={actions}
          tree={tree}
          onMultiSelect={selection.onEnterWith ? () => selection.onEnterWith?.(entry) : undefined}
          className="ease-tau-out absolute top-2 right-2 z-[1] opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100"
        />
      )}
      {/* 标题固定占两行高：同一行的文件无论标题一行还是两行，下面的信息行都对齐 */}
      <span
        title={entry.title}
        className="mt-2.5 line-clamp-2 h-[2.8em] text-[13px] leading-[1.4] font-medium [overflow-wrap:anywhere]"
      >
        {entry.title}
      </span>
      <span className="text-tau-micro text-ink-3 mt-1 flex min-w-0 items-center gap-1.5 tabular-nums">
        <Meta entry={entry} />
      </span>
    </article>
  );
}

export function RecentCard({ entry, onOpen }: { entry: PdfEntry; onOpen(): void }) {
  usePdfI18n();

  return (
    <button
      type="button"
      onClick={onOpen}
      className="hover:bg-hover ease-tau-out flex min-w-0 gap-3.5 rounded-[var(--tau-radius-lg)] p-3.5 text-left transition-colors duration-150 outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
    >
      <PdfCover entry={entry} bare className="w-[56px] self-start" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[14px] font-semibold">{entry.title}</span>
          <FormatMicroBadge entry={entry} />
        </span>
        <span className="text-tau-sm text-ink-3 truncate tabular-nums">
          {pdfText("file.openedAt", { date: pdfFormat.day(entry.openedAt) })}
          {entry.annotationCount > 0 &&
            pdfText("annotation.countSuffix", { count: pdfValue(entry.annotationCount) })}
        </span>
        {isEbookEntry(entry) ? (
          <span className="text-tau-micro text-ink-3 mt-auto flex items-center gap-2 tabular-nums">
            <ProgressBar percent={progress(entry) ?? 0} />
            <span className="max-w-[120px] truncate">
              {entry.lastChapterTitle || `${progress(entry) ?? 0}%`}
            </span>
          </span>
        ) : entry.lastPage && entry.pageCount ? (
          <span className="text-tau-micro text-ink-3 mt-auto flex items-center gap-2 tabular-nums">
            <ProgressBar percent={progress(entry) ?? 0} />
            {entry.lastPage} / {pdfText("file.pages", { count: pdfValue(entry.pageCount) })}
          </span>
        ) : entry.lastPage ? (
          <span className="text-tau-micro text-ink-3 mt-auto tabular-nums">
            {pdfText("reading.lastPage", { page: pdfValue(entry.lastPage) })}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function ProgressBar({ percent, className }: { percent: number; className?: string }) {
  return (
    <span className={cn("bg-line-1 h-[3px] flex-1 overflow-hidden rounded-full", className)}>
      <span className="bg-accent block h-full rounded-full" style={{ width: `${percent}%` }} />
    </span>
  );
}

const LIST_COLS =
  "grid grid-cols-[minmax(220px,2.6fr)_minmax(120px,1.2fr)_96px_56px_40px_minmax(72px,0.8fr)_28px] items-center gap-3";
const LIST_COLS_SELECT =
  "grid grid-cols-[24px_minmax(220px,2.6fr)_minmax(120px,1.2fr)_96px_56px_40px_minmax(72px,0.8fr)_28px] items-center gap-3";

const INDEX_DOT: Record<PdfIndexState, string> = {
  ready: "bg-ok",
  building: "bg-accent animate-pulse",
  failed: "bg-danger",
  none: "bg-ink-3",
};

export function PdfList({
  entries,
  sort,
  onSort,
  actions,
  selection,
  tree,
}: {
  entries: PdfEntry[];
  sort: PdfSort;
  onSort(sort: PdfSort): void;
  actions: PdfItemActions;
  selection: PdfSelection;
  tree: PdfTagNode[];
}) {
  usePdfI18n();
  const selecting = isSelectingMode(selection);
  const colsClass = selecting ? LIST_COLS_SELECT : LIST_COLS;
  const allSelected =
    selecting && entries.length > 0 && entries.every(entry => isEntrySelected(selection, entry));
  const someSelected = selecting && entries.some(entry => isEntrySelected(selection, entry));

  const head = (key: PdfSort, label: string) => (
    <button
      type="button"
      onClick={() => onSort(key)}
      className={cn(
        "hover:text-ink-1 inline-flex items-center gap-0.5 text-left",
        sort === key && "text-ink-1 font-medium"
      )}
    >
      {label}
      {sort === key && <ArrowDown className="size-3" strokeWidth={2} />}
    </button>
  );
  return (
    <div className="-mx-3">
      <div
        className={cn(
          colsClass,
          "bg-surface text-tau-sm text-ink-3 sticky top-0 z-[2] h-8 px-3 shadow-[0_1px_0_var(--tau-line-2)]"
        )}
      >
        {selecting && (
          <SelectionCheckbox
            checked={allSelected}
            indeterminate={!allSelected && someSelected}
            onClick={() => selection.onToggleAll?.()}
            className="-ml-1"
          />
        )}
        {head("name", pdfText("field.title"))}
        <span>{pdfText("field.tags")}</span>
        <span>{pdfText("field.status")}</span>
        {head("annotations", pdfText("field.annotations"))}
        <span>{pdfText("field.index")}</span>
        {head("opened", pdfText("sort.opened"))}
        <span />
      </div>
      {/* 行间保留 5px 留白，避免连续选中行底色粘连 */}
      <div className="mt-1.5 flex flex-col gap-[5px]">
        {entries.map(entry => (
          <Row
            key={entrySelectionKey(entry)}
            entry={entry}
            actions={actions}
            selection={selection}
            tree={tree}
          />
        ))}
      </div>
    </div>
  );
}

function Row({
  entry,
  actions,
  selection,
  tree,
}: {
  entry: PdfEntry;
  actions: PdfItemActions;
  selection: PdfSelection;
  tree: PdfTagNode[];
}) {
  usePdfI18n();
  const selected = isEntrySelected(selection, entry);
  const selecting = isSelectingMode(selection);
  const sub = [entry.author, entry.year, entry.publisher ?? entry.venue]
    .filter(Boolean)
    .join(" · ");

  const cell = (children: ReactNode) => (
    <span className="text-tau-sm text-ink-2 truncate tabular-nums">{children}</span>
  );
  const tagPills = (
    <>
      {entry.tags.slice(0, 2).map(tag => (
        <span
          key={tag}
          title={tag}
          className={cn(
            "text-tau-micro max-w-[96px] shrink truncate rounded-full px-2 py-px font-medium",
            tagTone(tag)
          )}
        >
          {tagLeaf(tag)}
        </span>
      ))}
      {entry.tags.length > 2 && (
        <span className="text-tau-micro text-ink-3 shrink-0 tabular-nums">
          +{pdfValue(entry.tags.length - 2)}
        </span>
      )}
    </>
  );

  return (
    <div
      tabIndex={0}
      aria-selected={selecting ? selected : undefined}
      onClick={e => activate(entry, actions, selection, e)}
      onKeyDown={e => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          if (selecting) selection.onToggle(entry, { shiftKey: false });
          else if (entry.fileMissing) actions.onRelocate(entry);
          else actions.onOpen(entry);
        }
      }}
      className={cn(
        selecting ? LIST_COLS_SELECT : LIST_COLS,
        "group w-full cursor-pointer rounded-[var(--tau-radius-md)] px-3 py-2 outline-none transition-[background-color,box-shadow] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]",
        selected
          ? "bg-selected shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--tau-accent)_22%,transparent)]"
          : "hover:bg-hover"
      )}
    >
      {selecting && (
        <SelectionCheckbox
          checked={selected}
          label={pdfText("select.item", { title: entry.title })}
          onClick={e => {
            e.stopPropagation();
            selection.onToggle(entry, e);
          }}
          className="-ml-1"
        />
      )}
      <span className="flex min-w-0 items-center gap-3">
        <PdfCover entry={entry} bare className="w-[28px] rounded-[2px]" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium" title={entry.title}>
            {entry.title}
          </span>
          <span className="text-tau-sm flex min-w-0 items-center gap-1.5">
            <FormatMicroBadge entry={entry} />
            {entry.fileMissing ? (
              <span className="text-danger truncate">{pdfText("file.missingAction")}</span>
            ) : (
              <span className="text-ink-3 truncate">{sub || entry.raw.fileName}</span>
            )}
          </span>
        </span>
      </span>
      {selecting ? (
        <span className="flex h-7 max-w-full min-w-0 items-center gap-1 px-1">{tagPills}</span>
      ) : (
        <span className="min-w-0" onClick={e => e.stopPropagation()}>
          <PdfTagPicker
            entries={[entry]}
            tree={tree}
            onToggle={(tag, add) => actions.onToggleTag(entry, tag, add)}
            trigger={
              <button
                type="button"
                aria-label={pdfText("tags.edit")}
                className="hover:bg-hover flex h-7 max-w-full min-w-0 items-center gap-1 rounded-[7px] px-1 text-left"
              >
                {tagPills}
                {entry.tags.length === 0 && (
                  <span className="text-tau-sm text-ink-3 opacity-0 group-hover:opacity-100">
                    {pdfText("tags.add")}
                  </span>
                )}
              </button>
            }
          />
        </span>
      )}
      <StatusCell entry={entry} />
      {cell(entry.annotationCount || "—")}
      <span
        title={pdfText(`index.${entry.index}`)}
        aria-label={pdfText(`index.${entry.index}`)}
        className={cn("size-1.5 rounded-full", INDEX_DOT[entry.index])}
      />
      {cell(pdfFormat.day(entry.openedAt))}
      {!selecting ? (
        <MoreMenu
          entry={entry}
          actions={actions}
          tree={tree}
          onMultiSelect={selection.onEnterWith ? () => selection.onEnterWith?.(entry) : undefined}
          className="ease-tau-out opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100"
        />
      ) : (
        <span />
      )}
    </div>
  );
}

function StatusCell({ entry }: { entry: PdfEntry }) {
  const percent = entry.status === "reading" ? progress(entry) : null;
  return (
    <span className="text-tau-sm text-ink-2 flex min-w-0 items-center gap-1.5 tabular-nums">
      <span className={cn("size-[7px] shrink-0 rounded-full", STATUS_DOT[entry.status])} />
      {percent != null ? (
        <>
          <span className="shrink-0">{pdfValue(percent)}%</span>
          <ProgressBar percent={percent} className="max-w-[40px]" />
        </>
      ) : (
        <span className="truncate">{pdfText(`status.${entry.status}`)}</span>
      )}
    </span>
  );
}
