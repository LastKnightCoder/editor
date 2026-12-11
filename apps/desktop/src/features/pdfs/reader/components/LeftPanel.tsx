/**
 * 阅读器左面板（纸内左栏，开关在面包屑最前）：目录 / 页面 / 标注 / 书签。
 * 「标注」是查找与跳转入口（页面上只在页边留图钉）；须在 DocumentGate 上下文内渲染（缩略图走独立 Stage 镜头）。
 */

import { useMemo, useState } from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  FileDown,
  FileText,
  FolderKanban,
  Layers,
  Link2,
  MessageCircle,
  MessageSquareText,
  Plus,
  Presentation,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { RenderLayer } from "@embedpdf/react/render";
import { Scrollbar, Stage } from "@embedpdf/react/stage";
import { Button, FADE_SCROLL_CLASS, FilterPill, IconButton, Menu, cn, useEdgeFade } from "@tau/ui";
import type { PdfAnnotation, PdfBookmark, PdfRelatedItems } from "@/types";
import { pdfFormat, pdfText, pdfValue, usePdfI18n } from "../../i18n";
import {
  COLOR_SPECS,
  PICKABLE_COLORS,
  annotationColor,
  annotationPage,
  filterAnnotations,
  isEngineAnnotation,
  isMarginNote,
  markupStyleOf,
  noteText,
  sortAnnotations,
  type AnnotationFilter,
} from "../annotationModel";
import { bookmarkPage } from "../data";
import {
  activeOutlineKey,
  collapsibleOutlineKeys,
  filterOutlineRows,
  type OutlineRow,
} from "../outline";
import { THUMBS_STAGE_TOKEN } from "../readerContext";
import type { LeftTab } from "../readerPrefs";
import { ListPluginActions } from "./PluginAnnotationActions";

interface LeftPanelProps {
  open: boolean;
  tab: LeftTab;
  onTabChange: (tab: LeftTab) => void;
  outline: OutlineRow[];
  /** 目录来源：native = PDF 原生书签；inferred = 无内置目录时复用后端推断章节 */
  outlineSource?: "native" | "inferred";
  /** 无目录且未建索引时提供一键生成入口 */
  onBuildIndexForOutline?: () => void;
  currentPage: number;
  records: PdfAnnotation[];
  activeRecordId: number | null;
  bookmarks: PdfBookmark[];
  /** 尚未导入 Tau 的原 PDF 标准标注数量 */
  nativeAnnotationCount?: number;
  importingNative?: boolean;
  onImportNative?: () => void;
  onJumpPage: (page: number) => void;
  onJumpAnnotation: (record: PdfAnnotation) => void;
  /** 可直接拖到白板时，左栏标注条目同样支持拖出 */
  onDragAnnotation?: (record: PdfAnnotation, event: React.DragEvent) => void;
  /** 标注转为卡片（复制原文与批注，记谱系）；不传则不显示 */
  onAnnotationToCard?: (record: PdfAnnotation) => void;
  /** 从「标注」栏打开导出弹窗，继承当前筛选条件 */
  onExportAnnotations?: (filter: AnnotationFilter) => void;
  onRemoveBookmark: (bookmark: PdfBookmark) => void;
  /** 「关联」页签数据与动作 */
  related?: PdfRelatedItems;
  allowRelated?: boolean;
  activeDocKey?: string | null;
  activeWhiteboardId?: number | null;
  onOpenRelatedChat?: (chatId: string) => void;
  onOpenRelatedDoc?: (kind: "card" | "article" | "project-item", id: number) => void;
  onOpenRelatedWhiteboard?: (whiteboardId: number) => void;
  onCreateCard?: () => void;
  onCreateArticle?: () => void;
  onCreateProjectDoc?: () => void;
  onLinkExistingDoc?: () => void;
  onCreateWhiteboard?: () => void;
  onLinkExistingWhiteboard?: () => void;
}

const TABS: Array<{ key: LeftTab; label: string }> = [
  {
    key: "toc",
    get label() {
      return pdfText("tab.toc");
    },
  },
  {
    key: "thumbs",
    get label() {
      return pdfText("tab.thumbs");
    },
  },
  {
    key: "anns",
    get label() {
      return pdfText("field.annotations");
    },
  },
  {
    key: "marks",
    get label() {
      return pdfText("tab.marks");
    },
  },
  {
    key: "links",
    get label() {
      return pdfText("tab.links");
    },
  },
];

function Empty({ children }: { children: React.ReactNode }) {
  usePdfI18n();

  return (
    <p className="text-tau-meta text-ink-3 px-2 py-6 text-center leading-relaxed">{children}</p>
  );
}

function ScrollBody({ children, className }: { children: React.ReactNode; className?: string }) {
  usePdfI18n();

  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useEdgeFade(el);
  return (
    <div ref={setEl} className={cn(FADE_SCROLL_CLASS, "min-h-0 flex-1", className)}>
      {children}
    </div>
  );
}

export function LeftPanel(props: LeftPanelProps) {
  usePdfI18n();

  const { open, tab, onTabChange, allowRelated = true } = props;
  const activeTab = !allowRelated && tab === "links" ? "toc" : tab;
  return (
    <aside
      aria-label={pdfText("reader.navigation")}
      aria-hidden={!open}
      className={cn(
        "ease-tau-out flex min-h-0 shrink-0 flex-col overflow-hidden transition-[width,opacity] duration-[220ms]",
        open ? "w-[264px] opacity-100" : "pointer-events-none w-0 opacity-0"
      )}
    >
      <div className="flex min-h-0 w-[264px] flex-1 flex-col">
        {/* 栏头与对话栏头同高（44px）、同为 28px 按钮，两侧正文从同一条线开始 */}
        <div
          role="tablist"
          aria-label={pdfText("reader.leftPanel")}
          className="flex h-11 shrink-0 items-center gap-0.5 overflow-x-auto pr-2 pl-2.5"
        >
          {TABS.filter(t => allowRelated || t.key !== "links").map(t => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={activeTab === t.key}
              onClick={() => onTabChange(t.key)}
              className={cn(
                "rounded-tau-sm text-tau-sm ease-tau-out h-7 shrink-0 px-2 transition-colors duration-[160ms]",
                activeTab === t.key
                  ? "text-ink-1 font-semibold"
                  : "text-ink-3 hover:bg-hover hover:text-ink-1"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 pt-1 pr-1.5 pb-3 pl-3">
          {activeTab === "toc" && <OutlineList {...props} />}
          {activeTab === "thumbs" && (
            <ThumbList currentPage={props.currentPage} onJump={props.onJumpPage} />
          )}
          {activeTab === "anns" && <AnnotationList {...props} />}
          {activeTab === "marks" && <BookmarkList {...props} />}
          {activeTab === "links" && <LinksList {...props} />}
        </div>
      </div>
    </aside>
  );
}

function OutlineList({
  outline,
  outlineSource = "native",
  onBuildIndexForOutline,
  currentPage,
  onJumpPage,
}: LeftPanelProps) {
  usePdfI18n();

  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const active = useMemo(() => activeOutlineKey(outline, currentPage), [outline, currentPage]);
  const collapsibleKeys = useMemo(() => collapsibleOutlineKeys(outline), [outline]);
  const visibleRows = useMemo(
    () => filterOutlineRows(outline, query, collapsed),
    [outline, query, collapsed]
  );

  if (outline.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
        <p className="text-tau-meta text-ink-3 leading-relaxed">{pdfText("outline.empty")}</p>
        {onBuildIndexForOutline && (
          <Button variant="secondary" size="sm" onClick={onBuildIndexForOutline}>
            <Sparkles size={13} strokeWidth={1.75} />
            {pdfText("outline.buildIndex")}
          </Button>
        )}
      </div>
    );
  }

  const allCollapsed = collapsibleKeys.length > 0 && collapsed.size >= collapsibleKeys.length;

  const toggleNode = (key: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAll = () => {
    setCollapsed(allCollapsed ? new Set() : new Set(collapsibleKeys));
  };

  return (
    <>
      <div className="mr-2 flex items-center gap-1">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search
            size={13}
            strokeWidth={1.75}
            className="text-ink-3 pointer-events-none absolute left-2"
          />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={pdfText("outline.searchPlaceholder")}
            aria-label={pdfText("outline.searchPlaceholder")}
            className="border-line-1 bg-canvas text-ink-1 placeholder:text-ink-3 focus:border-accent rounded-tau-sm h-7 w-full border pr-6 pl-7 text-[12px] transition-colors duration-150 outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label={pdfText("action.clear")}
              onClick={() => setQuery("")}
              className="text-ink-3 hover:text-ink-1 absolute right-1 grid size-5 place-items-center rounded"
            >
              <X size={12} strokeWidth={1.8} />
            </button>
          )}
        </div>
        {collapsibleKeys.length > 0 && !query.trim() && (
          <IconButton
            title={allCollapsed ? pdfText("outline.expandAll") : pdfText("outline.collapseAll")}
            aria-label={
              allCollapsed ? pdfText("outline.expandAll") : pdfText("outline.collapseAll")
            }
            onClick={toggleAll}
            className="size-7 shrink-0"
          >
            {allCollapsed ? (
              <ChevronsUpDown size={14} strokeWidth={1.75} />
            ) : (
              <ChevronsDownUp size={14} strokeWidth={1.75} />
            )}
          </IconButton>
        )}
      </div>

      {outlineSource === "inferred" && (
        <div className="bg-canvas border-line-2 text-tau-meta text-ink-2 rounded-tau-sm mr-2 flex items-center gap-1.5 border px-2 py-1.5">
          <Sparkles size={12} strokeWidth={1.8} className="text-accent shrink-0" />
          <span className="truncate">{pdfText("outline.inferredHint")}</span>
        </div>
      )}

      {visibleRows.length === 0 ? (
        <Empty>{pdfText("outline.searchEmpty")}</Empty>
      ) : (
        <ScrollBody>
          {visibleRows.map(({ row, hasChildren, isCollapsed }) => (
            <div
              key={row.key}
              className={cn(
                "rounded-tau-sm ease-tau-out flex w-full items-center gap-1 pr-2 transition-colors duration-[160ms]",
                row.key === active
                  ? "bg-selected text-accent-text"
                  : "text-ink-2 hover:bg-hover hover:text-ink-1",
                row.depth === 0 && "text-ink-1 font-medium"
              )}
              style={{ paddingLeft: 4 + row.depth * 14 }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  aria-label={isCollapsed ? pdfText("outline.expand") : pdfText("outline.collapse")}
                  onClick={() => toggleNode(row.key)}
                  className="text-ink-3 hover:text-ink-1 grid size-5 shrink-0 place-items-center rounded transition-transform duration-150"
                >
                  <ChevronDown
                    size={12}
                    strokeWidth={2}
                    className={cn(isCollapsed && "-rotate-90")}
                  />
                </button>
              ) : (
                <span aria-hidden className="size-5 shrink-0" />
              )}
              <button
                type="button"
                disabled={row.page == null}
                onClick={() => row.page != null && onJumpPage(row.page)}
                className="text-tau-sm flex min-w-0 flex-1 items-baseline gap-2 py-1.5 text-left"
              >
                <span className="min-w-0 flex-1 truncate">
                  {row.titleMissing ? pdfText("fallback.untitled") : row.title}
                </span>
                {row.page != null && (
                  <span className="text-tau-meta text-ink-3 shrink-0 tabular-nums">{row.page}</span>
                )}
              </button>
            </div>
          ))}
        </ScrollBody>
      )}
    </>
  );
}

function ThumbList({
  currentPage,
  onJump,
}: {
  currentPage: number;
  onJump: (page: number) => void;
}) {
  usePdfI18n();

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <Stage
        token={THUMBS_STAGE_TOKEN}
        className="min-h-0 flex-1"
        overlay={<Scrollbar axis="y" className="right-0.5" />}
        pageChrome={page => {
          const pageNumber = page.pageIndex + 1;
          const active = pageNumber === currentPage;
          return (
            <button
              type="button"
              onClick={() => onJump(pageNumber)}
              aria-label={pdfText("page.number", { page: pdfValue(pageNumber) })}
              aria-current={active ? "page" : undefined}
              className="group/thumb absolute inset-0 cursor-pointer text-left focus:outline-none"
            >
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute top-0 right-0 left-0 rounded-[3px] transition-shadow duration-150",
                  active
                    ? "ring-accent ring-2"
                    : "group-hover/thumb:ring-line-2 group-hover/thumb:ring-1"
                )}
                style={{ height: page.transform.viewHeight }}
              />
              <span
                className={cn(
                  "text-tau-meta absolute right-0 bottom-0 left-0 flex items-center justify-center tabular-nums",
                  active ? "text-accent-text font-medium" : "text-ink-3"
                )}
                style={{ height: page.frame.bottom }}
              >
                {pageNumber}
              </span>
            </button>
          );
        }}
      >
        {() => <RenderLayer thumbnail />}
      </Stage>
    </div>
  );
}

function AnnotationList({
  records,
  activeRecordId,
  nativeAnnotationCount = 0,
  importingNative = false,
  onImportNative,
  onJumpAnnotation,
  onDragAnnotation,
  onAnnotationToCard,
  onExportAnnotations,
}: LeftPanelProps) {
  usePdfI18n();

  const [filter, setFilter] = useState<AnnotationFilter>("all");
  const sorted = useMemo(() => sortAnnotations(records), [records]);
  const list = useMemo(() => filterAnnotations(sorted, filter), [sorted, filter]);
  return (
    <>
      <div className="mr-2 flex items-center gap-1.5">
        <FilterPill
          active={filter === "all"}
          onClick={() => setFilter("all")}
          label={pdfText("source.all")}
          count={records.length}
        />
        <FilterPill
          active={filter === "notes"}
          onClick={() => setFilter("notes")}
          label={pdfText("filter.hasNotes")}
        />
        <span className="flex-1" />
        {PICKABLE_COLORS.map(color => (
          <button
            key={color}
            type="button"
            title={pdfText("filter.color", { color: pdfValue(pdfText(`color.${color}`)) })}
            aria-label={pdfText("filter.color", { color: pdfValue(pdfText(`color.${color}`)) })}
            aria-pressed={filter === color}
            onClick={() => setFilter(filter === color ? "all" : color)}
            className={cn(
              "size-3 shrink-0 rounded-full",
              COLOR_SPECS[color].swatch,
              filter === color && "ring-accent ring-2 ring-offset-1"
            )}
          />
        ))}
        {onExportAnnotations && records.length > 0 && (
          <IconButton
            title={pdfText("export.fromAnnotationsHint")}
            aria-label={pdfText("export.fromAnnotationsHint")}
            onClick={() => onExportAnnotations(filter)}
            className="ml-0.5 size-6 shrink-0"
          >
            <Download size={14} strokeWidth={1.85} />
          </IconButton>
        )}
      </div>
      {nativeAnnotationCount > 0 && onImportNative && (
        <div className="bg-canvas border-line-1 rounded-tau-md mr-2 flex items-center gap-2 border px-2.5 py-2">
          <FileDown size={15} strokeWidth={1.8} className="text-accent shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-tau-meta text-ink-1 font-medium">
              {pdfText("nativeImport.bannerTitle", { count: pdfValue(nativeAnnotationCount) })}
            </p>
            <p className="text-ink-3 truncate text-[11px]">{pdfText("nativeImport.bannerHint")}</p>
          </div>
          <Button
            variant="primary"
            size="sm"
            disabled={importingNative}
            onClick={onImportNative}
            className="h-6 shrink-0 px-2 text-[11.5px]"
          >
            {importingNative ? pdfText("nativeImport.importing") : pdfText("nativeImport.action")}
          </Button>
        </div>
      )}
      {records.length === 0 ? (
        <Empty>
          {pdfText("annotation.emptySelectHint")}
          <br />
          {pdfText("annotation.emptyAreaHint")}
          <br />
          {pdfText("annotation.emptyMarginHint")}
        </Empty>
      ) : list.length === 0 ? (
        <Empty>{pdfText("annotation.emptyFiltered")}</Empty>
      ) : (
        <ScrollBody>
          <div className="flex flex-col gap-0.5">
            {list.map(record => {
              const spec = COLOR_SPECS[annotationColor(record)];
              const margin = isMarginNote(record);
              const style = isEngineAnnotation(record) ? markupStyleOf(record.annotation) : null;
              const note = noteText(record);
              // 区域截图有图或有批注均可直接转为带图文献卡片
              const canConvert =
                record.type !== "area" || Boolean(record.areaData?.captureUrl || note);
              const canToCard = onAnnotationToCard && canConvert;
              const canDrag = Boolean(
                onDragAnnotation &&
                !margin &&
                (record.type !== "area" || record.areaData?.captureUrl)
              );
              return (
                <div key={record.id} className="group relative">
                  <button
                    type="button"
                    draggable={canDrag}
                    title={canDrag ? pdfText("board.dragHighlightHint") : undefined}
                    onClick={() => onJumpAnnotation(record)}
                    onDragStart={
                      canDrag
                        ? e => {
                            e.stopPropagation();
                            onDragAnnotation?.(record, e);
                          }
                        : undefined
                    }
                    className={cn(
                      "rounded-tau-sm ease-tau-out flex w-full flex-col gap-1 px-2 py-2 text-left transition-colors duration-[160ms]",
                      canDrag && "cursor-grab active:cursor-grabbing",
                      record.id === activeRecordId ? "bg-selected" : "hover:bg-hover"
                    )}
                  >
                    <span
                      className={cn(
                        "text-tau-sm text-ink-1 line-clamp-3 border-l-[3px] pl-2 leading-relaxed",
                        margin ? "border-ink-3/40" : spec.border
                      )}
                    >
                      {/* 页边批注没有原文，主行就是批注 */}
                      {margin ? note : pdfFormat.annotationSnippet(record)}
                    </span>
                    {note && !margin && (
                      <span className="text-tau-meta text-ink-2 flex gap-1.5 pl-0.5">
                        <MessageSquareText
                          size={12}
                          strokeWidth={1.75}
                          className="mt-[3px] shrink-0"
                        />
                        <span className="line-clamp-2">{note}</span>
                      </span>
                    )}
                    <span className="text-tau-meta text-ink-3 pl-0.5 tabular-nums">
                      {pdfText("page.number", { page: pdfValue(annotationPage(record)) })}
                      {margin ? pdfText("annotation.marginSuffix") : ""}
                      {style && style !== "highlight" ? ` · ${pdfText(`markup.${style}`)}` : ""}
                    </span>
                  </button>
                  <div className="absolute right-1.5 bottom-1.5 flex gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100">
                    {canToCard && (
                      <IconButton
                        title={pdfText("annotation.toCard")}
                        onClick={() => onAnnotationToCard(record)}
                        className="bg-surface shadow-lift size-[24px] rounded-[7px]"
                      >
                        <Layers className="size-[12px]" strokeWidth={1.75} />
                      </IconButton>
                    )}
                    <ListPluginActions recordId={record.id} />
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollBody>
      )}
    </>
  );
}

function BookmarkList({ bookmarks, onJumpPage, onRemoveBookmark }: LeftPanelProps) {
  usePdfI18n();

  const rows = useMemo(
    () =>
      bookmarks
        .map(bookmark => ({ bookmark, page: bookmarkPage(bookmark) }))
        .sort((a, b) => (a.page ?? 0) - (b.page ?? 0)),
    [bookmarks]
  );
  if (rows.length === 0) {
    return <Empty>{pdfText("bookmark.empty")}</Empty>;
  }
  return (
    <ScrollBody>
      {rows.map(({ bookmark, page }) => (
        <div
          key={bookmark.id}
          className="rounded-tau-sm group/mark hover:bg-hover ease-tau-out flex items-center transition-colors duration-[160ms]"
        >
          <button
            type="button"
            onClick={() => page != null && onJumpPage(page)}
            className="text-tau-sm text-ink-1 flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 text-left"
          >
            <Bookmark
              size={13}
              strokeWidth={1.75}
              className="text-accent shrink-0"
              fill="currentColor"
            />
            <span className="min-w-0 flex-1 truncate">{bookmark.bookmark.title}</span>
            {page != null && (
              <span className="text-tau-meta text-ink-3 shrink-0 tabular-nums">
                {pdfText("page.number", { page: pdfValue(page) })}
              </span>
            )}
          </button>
          {/* 删除占固定槽位、悬停淡入，不顶开行宽 */}
          <button
            type="button"
            title={pdfText("bookmark.delete")}
            aria-label={pdfText("bookmark.delete")}
            onClick={() => onRemoveBookmark(bookmark)}
            className="text-ink-3 hover:text-ink-1 grid size-7 shrink-0 place-items-center opacity-0 transition-opacity group-hover/mark:opacity-100"
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        </div>
      ))}
    </ScrollBody>
  );
}

const DOC_KIND_ICON = {
  card: Layers,
  article: FileText,
  "project-item": FolderKanban,
} as const;

const DOC_KIND_LABEL_KEY = {
  card: "links.kindCard",
  article: "links.kindArticle",
  "project-item": "links.kindProjectItem",
} as const;

function LinksList({
  related,
  activeDocKey,
  activeWhiteboardId,
  onOpenRelatedChat,
  onOpenRelatedDoc,
  onOpenRelatedWhiteboard,
  onCreateCard,
  onCreateArticle,
  onCreateProjectDoc,
  onLinkExistingDoc,
  onCreateWhiteboard,
  onLinkExistingWhiteboard,
}: LeftPanelProps) {
  usePdfI18n();
  const chats = related?.chats ?? [];
  const documents = related?.documents ?? [];
  const whiteboards = related?.whiteboards ?? [];

  return (
    <ScrollBody className="space-y-4 pr-1">
      {/* 关联对话 */}
      <section className="space-y-1">
        <div className="flex items-center justify-between px-1.5">
          <span className="text-tau-meta text-ink-3 font-medium">
            {pdfText("links.chats")}
            {chats.length > 0 && (
              <span className="ml-1 tabular-nums opacity-75">{chats.length}</span>
            )}
          </span>
        </div>
        {chats.length === 0 ? (
          <p className="text-tau-meta text-ink-3/80 px-1.5 py-1">{pdfText("links.emptyChats")}</p>
        ) : (
          <div className="space-y-0.5">
            {chats.map(chat => (
              <button
                key={chat.id}
                type="button"
                onClick={() => onOpenRelatedChat?.(chat.id)}
                className="rounded-tau-sm text-tau-sm text-ink-1 hover:bg-hover ease-tau-out flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors duration-[160ms]"
              >
                <MessageCircle size={13} strokeWidth={1.75} className="text-ink-3 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 关联文档（卡片 / 文章 / 项目文档） */}
      <section className="space-y-1">
        <div className="flex items-center justify-between px-1.5">
          <span className="text-tau-meta text-ink-3 font-medium">
            {pdfText("links.documents")}
            {documents.length > 0 && (
              <span className="ml-1 tabular-nums opacity-75">{documents.length}</span>
            )}
          </span>
          {(onCreateCard || onCreateArticle || onCreateProjectDoc || onLinkExistingDoc) && (
            <Menu
              align="end"
              trigger={
                <IconButton
                  title={pdfText("links.addDocument")}
                  aria-label={pdfText("links.addDocument")}
                  className="size-6"
                >
                  <Plus size={14} strokeWidth={1.75} />
                </IconButton>
              }
            >
              {onCreateCard && (
                <Menu.Item icon={<Layers size={14} />} onSelect={onCreateCard}>
                  {pdfText("links.newCard")}
                </Menu.Item>
              )}
              {onCreateArticle && (
                <Menu.Item icon={<FileText size={14} />} onSelect={onCreateArticle}>
                  {pdfText("links.newArticle")}
                </Menu.Item>
              )}
              {onCreateProjectDoc && (
                <Menu.Item icon={<FolderKanban size={14} />} onSelect={onCreateProjectDoc}>
                  {pdfText("links.newProjectDoc")}
                </Menu.Item>
              )}
              {onLinkExistingDoc && (
                <>
                  <Menu.Separator />
                  <Menu.Item icon={<Link2 size={14} />} onSelect={onLinkExistingDoc}>
                    {pdfText("links.linkExistingDoc")}
                  </Menu.Item>
                </>
              )}
            </Menu>
          )}
        </div>
        {documents.length === 0 ? (
          <p className="text-tau-meta text-ink-3/80 px-1.5 py-1">{pdfText("links.emptyDocs")}</p>
        ) : (
          <div className="space-y-0.5">
            {documents.map(doc => {
              const Icon = DOC_KIND_ICON[doc.kind];
              const key = `${doc.kind}:${doc.id}`;
              const active = activeDocKey === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onOpenRelatedDoc?.(doc.kind, doc.id)}
                  className={cn(
                    "rounded-tau-sm text-tau-sm ease-tau-out flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors duration-[160ms]",
                    active
                      ? "bg-selected text-accent-text font-medium"
                      : "text-ink-1 hover:bg-hover"
                  )}
                >
                  <Icon
                    size={13}
                    strokeWidth={1.75}
                    className={cn("shrink-0", active ? "text-accent-text" : "text-ink-3")}
                  />
                  <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                  <span className="text-tau-meta text-ink-3 shrink-0 text-[11px]">
                    {pdfText(DOC_KIND_LABEL_KEY[doc.kind])}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 关联白板 */}
      <section className="space-y-1">
        <div className="flex items-center justify-between px-1.5">
          <span className="text-tau-meta text-ink-3 font-medium">
            {pdfText("links.whiteboards")}
            {whiteboards.length > 0 && (
              <span className="ml-1 tabular-nums opacity-75">{whiteboards.length}</span>
            )}
          </span>
          {(onCreateWhiteboard || onLinkExistingWhiteboard) && (
            <Menu
              align="end"
              trigger={
                <IconButton
                  title={pdfText("links.addWhiteboard")}
                  aria-label={pdfText("links.addWhiteboard")}
                  className="size-6"
                >
                  <Plus size={14} strokeWidth={1.75} />
                </IconButton>
              }
            >
              {onCreateWhiteboard && (
                <Menu.Item icon={<Presentation size={14} />} onSelect={onCreateWhiteboard}>
                  {pdfText("links.newWhiteboard")}
                </Menu.Item>
              )}
              {onLinkExistingWhiteboard && (
                <>
                  <Menu.Separator />
                  <Menu.Item icon={<Link2 size={14} />} onSelect={onLinkExistingWhiteboard}>
                    {pdfText("links.linkExistingWhiteboard")}
                  </Menu.Item>
                </>
              )}
            </Menu>
          )}
        </div>
        {whiteboards.length === 0 ? (
          <p className="text-tau-meta text-ink-3/80 px-1.5 py-1">
            {pdfText("links.emptyWhiteboards")}
          </p>
        ) : (
          <div className="space-y-0.5">
            {whiteboards.map(wb => {
              const active = activeWhiteboardId === wb.id;
              return (
                <button
                  key={wb.id}
                  type="button"
                  onClick={() => onOpenRelatedWhiteboard?.(wb.id)}
                  className={cn(
                    "rounded-tau-sm text-tau-sm ease-tau-out flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors duration-[160ms]",
                    active
                      ? "bg-selected text-accent-text font-medium"
                      : "text-ink-1 hover:bg-hover"
                  )}
                >
                  <Presentation
                    size={13}
                    strokeWidth={1.75}
                    className={cn("shrink-0", active ? "text-accent-text" : "text-ink-3")}
                  />
                  <span className="min-w-0 flex-1 truncate">{wb.title}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </ScrollBody>
  );
}
