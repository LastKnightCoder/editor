/**
 * PDF 列表条目：封面格、「最近打开」续读卡、列表排布（行式，点列头排序），以及共用的操作菜单。
 * 多选：悬停露出左上角勾选框；⌘/Ctrl 或 Shift 点击、已在多选中时点击都只切换勾选，不打开。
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
  MoreHorizontal,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Checkbox, IconButton, Menu, cn } from "@tau/ui";
import type { PdfReadingStatus } from "@/types";
import {
  tagLeaf,
  type PdfEntry,
  type PdfIndexState,
  type PdfSort,
  type PdfTagNode,
} from "../model";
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

/** 多选：selected 为当前勾选集合；onToggle 收到点击事件以便区分 Shift 区间 */
export interface PdfSelection {
  selected: ReadonlySet<number>;
  onToggle(entry: PdfEntry, event: MouseEvent): void;
}

const MANUAL_STATUSES = ["unread", "reading", "done"] as const;

function MenuIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-[15px] shrink-0" strokeWidth={1.75} />;
}

/** 菜单项按渲染函数直接返回 Menu 子项（组件库按声明树解析键盘导航） */
function menuItems(entry: PdfEntry, actions: PdfItemActions, onOpenTags: () => void) {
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
        {pdfText("info.menu")}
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
      <Menu.Item icon={<MenuIcon icon={Copy} />} onSelect={() => actions.onCopyBibtex(entry)}>
        {pdfText("bib.copy")}
      </Menu.Item>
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
  className,
}: {
  entry: PdfEntry;
  actions: PdfItemActions;
  tree: PdfTagNode[];
  className?: string;
}) {
  usePdfI18n();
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
        {menuItems(entry, actions, () => setTagsOpen(true))}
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
  if (selection.selected.size > 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    selection.onToggle(entry, event);
    return;
  }
  if (entry.fileMissing) actions.onRelocate(entry);
  else actions.onOpen(entry);
}

function SelectBox({
  entry,
  selection,
  className,
}: {
  entry: PdfEntry;
  selection: PdfSelection;
  className?: string;
}) {
  const checked = selection.selected.has(entry.id);
  return (
    <span
      className={className}
      onClick={e => {
        e.stopPropagation();
        e.preventDefault();
        selection.onToggle(entry, e);
      }}
    >
      <Checkbox
        checked={checked}
        readOnly
        tabIndex={-1}
        aria-label={pdfText("select.item", { title: entry.title })}
      />
    </span>
  );
}

const progress = (entry: PdfEntry) =>
  entry.lastPage && entry.pageCount
    ? Math.min(100, Math.round((entry.lastPage / entry.pageCount) * 100))
    : null;

/** 条目信息行：在读时给进度，否则页数 · 标注数（都没有时给添加日期）；文件丢失时给出提示 */
export function Meta({ entry }: { entry: PdfEntry }) {
  usePdfI18n();

  if (entry.fileMissing)
    return <span className="text-danger">{pdfText("file.missingAction")}</span>;
  const percent = entry.status === "reading" ? progress(entry) : null;
  return (
    <>
      {percent != null ? (
        <span>{pdfText("reading.percent", { percent: pdfValue(percent) })}</span>
      ) : entry.pageCount ? (
        <span>{pdfText("file.pages", { count: pdfValue(entry.pageCount) })}</span>
      ) : null}
      {entry.annotationCount > 0 && (
        <span>{pdfText("file.annotations", { count: pdfValue(entry.annotationCount) })}</span>
      )}
      {!entry.pageCount && entry.annotationCount === 0 && (
        <span>{pdfText("file.addedAt", { date: pdfFormat.day(entry.addedAt) })}</span>
      )}
    </>
  );
}

const SELECT_REVEAL =
  "ease-tau-out opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100";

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
  const selected = selection.selected.has(entry.id);
  const selecting = selection.selected.size > 0;

  return (
    <article
      tabIndex={0}
      aria-selected={selecting ? selected : undefined}
      onClick={e => activate(entry, actions, selection, e)}
      onKeyDown={e => {
        if (e.key === "Enter" && e.target === e.currentTarget) actions.onOpen(entry);
      }}
      className="group relative min-w-0 cursor-pointer outline-none"
    >
      <PdfCover
        entry={entry}
        className={cn(
          "ease-tau-out group-hover:shadow-lift w-full transition-shadow duration-150 group-focus-visible:shadow-[var(--tau-focus-ring)]",
          selected && "shadow-[var(--tau-focus-ring)]"
        )}
      />
      <SelectBox
        entry={entry}
        selection={selection}
        className={cn(
          "bg-surface/90 absolute top-1.5 left-1.5 z-[1] rounded-[7px]",
          selecting || selected ? "opacity-100" : SELECT_REVEAL
        )}
      />
      {!selecting && (
        <MoreMenu
          entry={entry}
          actions={actions}
          tree={tree}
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
      <span className="text-tau-micro text-ink-3 mt-1 flex gap-2 tabular-nums">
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
        <span className="truncate text-[14px] font-semibold">{entry.title}</span>
        <span className="text-tau-sm text-ink-3 truncate tabular-nums">
          {pdfText("file.openedAt", { date: pdfFormat.day(entry.openedAt) })}
          {entry.annotationCount > 0 &&
            pdfText("annotation.countSuffix", { count: pdfValue(entry.annotationCount) })}
        </span>
        {entry.lastPage && entry.pageCount ? (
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
      <div className={cn(LIST_COLS, "text-tau-sm text-ink-3 px-3 py-2")}>
        <span />
        {head("name", pdfText("field.title"))}
        <span>{pdfText("field.tags")}</span>
        <span>{pdfText("field.status")}</span>
        {head("annotations", pdfText("field.annotations"))}
        <span>{pdfText("field.index")}</span>
        {head("opened", pdfText("sort.opened"))}
        <span />
      </div>
      {entries.map(entry => (
        <Row key={entry.id} entry={entry} actions={actions} selection={selection} tree={tree} />
      ))}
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
  const selected = selection.selected.has(entry.id);
  const selecting = selection.selected.size > 0;
  const sub = [entry.author, entry.year, entry.venue].filter(Boolean).join(" · ");

  const cell = (children: ReactNode) => (
    <span className="text-tau-sm text-ink-2 truncate tabular-nums">{children}</span>
  );
  return (
    <div
      tabIndex={0}
      aria-selected={selecting ? selected : undefined}
      onClick={e => activate(entry, actions, selection, e)}
      onKeyDown={e => {
        if (e.key === "Enter" && e.target === e.currentTarget) actions.onOpen(entry);
      }}
      className={cn(
        LIST_COLS,
        "group w-full cursor-pointer rounded-[var(--tau-radius-md)] px-3 py-2 outline-none focus-visible:shadow-[var(--tau-focus-ring)]",
        selected ? "bg-selected" : "hover:bg-hover"
      )}
    >
      <SelectBox
        entry={entry}
        selection={selection}
        className={cn("-ml-1", selecting || selected ? "opacity-100" : SELECT_REVEAL)}
      />
      <span className="flex min-w-0 items-center gap-3">
        <PdfCover entry={entry} bare className="w-[28px] rounded-[2px]" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium" title={entry.title}>
            {entry.title}
          </span>
          <span className="text-tau-sm truncate">
            {entry.fileMissing ? (
              <span className="text-danger">{pdfText("file.missingAction")}</span>
            ) : (
              <span className="text-ink-3">{sub || entry.raw.fileName}</span>
            )}
          </span>
        </span>
      </span>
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
              {entry.tags.length === 0 && (
                <span className="text-tau-sm text-ink-3 opacity-0 group-hover:opacity-100">
                  {pdfText("tags.add")}
                </span>
              )}
            </button>
          }
        />
      </span>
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
