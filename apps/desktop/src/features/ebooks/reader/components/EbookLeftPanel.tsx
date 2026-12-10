/**
 * 电子书阅读器左面板（264px，顶栏 44px）：目录 / 标注 / 书签 / 关联，结构与术语与 PDF 左面板完全对齐。
 */

import { useMemo, useState } from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  FolderKanban,
  Highlighter,
  Layers,
  Link2,
  List,
  MessageCircle,
  MessageSquare,
  Plus,
  Presentation,
  Search,
  Trash2,
} from "lucide-react";
import type { EbookTocItem } from "@tau/epub-engine";
import { Button, FadeScroll, IconButton, Input, Menu, cn } from "@tau/ui";
import type { EbookAnnotation, EbookBookmark, EbookRelatedItems } from "@/types";
import { pdfText, usePdfI18n } from "@/features/pdfs/i18n";
import {
  COLOR_SPECS,
  PICKABLE_COLORS,
  type AnnotationFilter,
} from "@/features/pdfs/reader/annotationModel";
import { ebookNotePlainText, filterEbookAnnotations, sortEbookAnnotations } from "../../model";
import { useEbookI18n } from "../../i18n";
import type { EbookLeftTab } from "../readerPrefs";

interface EbookLeftPanelProps {
  tab: EbookLeftTab;
  onTabChange: (tab: EbookLeftTab) => void;
  toc: EbookTocItem[];
  currentHref: string | null;
  onJumpHref: (href: string) => void;
  annotations: EbookAnnotation[];
  onJumpAnnotation: (ann: EbookAnnotation) => void;
  onEditAnnotationNote: (ann: EbookAnnotation) => void;
  onAskAnnotation: (ann: EbookAnnotation) => void;
  onDeleteAnnotation: (ann: EbookAnnotation) => void;
  bookmarks: EbookBookmark[];
  onAddBookmark: () => void;
  onJumpBookmark: (bm: EbookBookmark) => void;
  onDeleteBookmark: (bm: EbookBookmark) => void;
  related: EbookRelatedItems;
  onOpenRelatedChat: (chatId: string) => void;
  onOpenRelatedDoc: (kind: "card" | "article" | "project-item", id: number) => void;
  onOpenRelatedWhiteboard: (id: number) => void;
  onCreateCard: () => void;
  onCreateArticle: () => void;
  onCreateProjectDoc: () => void;
  onLinkExistingDoc: () => void;
  onCreateWhiteboard: () => void;
  onLinkExistingWhiteboard: () => void;
}

export function EbookLeftPanel(props: EbookLeftPanelProps) {
  usePdfI18n();
  useEbookI18n();
  const { tab, onTabChange } = props;

  const relatedCount =
    props.related.chats.length + props.related.documents.length + props.related.whiteboards.length;

  const tabs: Array<{ key: EbookLeftTab; icon: typeof List; label: string; count?: number }> = [
    { key: "toc", icon: List, label: pdfText("tab.toc") },
    {
      key: "annotations",
      icon: Highlighter,
      label: pdfText("field.annotations"),
      count: props.annotations.length,
    },
    {
      key: "bookmarks",
      icon: Bookmark,
      label: pdfText("tab.marks"),
      count: props.bookmarks.length,
    },
    {
      key: "related",
      icon: Link2,
      label: pdfText("tab.links"),
      count: relatedCount,
    },
  ];

  return (
    <aside className="border-line-1 bg-surface flex h-full w-[264px] shrink-0 flex-col border-r">
      <div
        role="tablist"
        aria-label={pdfText("reader.leftPanel")}
        className="border-line-2 flex h-[44px] shrink-0 items-center gap-0.5 border-b px-2"
      >
        {tabs.map(item => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => onTabChange(item.key)}
              className={cn(
                "text-tau-sm ease-tau-out inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-[7px] px-1.5 font-medium transition-colors duration-150",
                active
                  ? "bg-selected text-accent-text"
                  : "text-ink-2 hover:bg-hover hover:text-ink-1"
              )}
            >
              <Icon size={13.5} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">{item.label}</span>
              {typeof item.count === "number" && item.count > 0 && (
                <span className="text-[10.5px] tabular-nums opacity-75">{item.count}</span>
              )}
            </button>
          );
        })}
      </div>

      <FadeScroll className="min-h-0 flex-1 px-2.5 py-2.5">
        {tab === "toc" && (
          <TocTab
            items={props.toc}
            currentHref={props.currentHref}
            annotations={props.annotations}
            onSelect={props.onJumpHref}
          />
        )}
        {tab === "annotations" && (
          <AnnotationsTab
            annotations={props.annotations}
            onJump={props.onJumpAnnotation}
            onEditNote={props.onEditAnnotationNote}
            onAsk={props.onAskAnnotation}
            onDelete={props.onDeleteAnnotation}
          />
        )}
        {tab === "bookmarks" && (
          <BookmarksTab
            bookmarks={props.bookmarks}
            onAdd={props.onAddBookmark}
            onJump={props.onJumpBookmark}
            onDelete={props.onDeleteBookmark}
          />
        )}
        {tab === "related" && (
          <RelatedTab
            related={props.related}
            onOpenChat={props.onOpenRelatedChat}
            onOpenDoc={props.onOpenRelatedDoc}
            onOpenWhiteboard={props.onOpenRelatedWhiteboard}
            onCreateCard={props.onCreateCard}
            onCreateArticle={props.onCreateArticle}
            onCreateProjectDoc={props.onCreateProjectDoc}
            onLinkExistingDoc={props.onLinkExistingDoc}
            onCreateWhiteboard={props.onCreateWhiteboard}
            onLinkExistingWhiteboard={props.onLinkExistingWhiteboard}
          />
        )}
      </FadeScroll>
    </aside>
  );
}

function collectCollapsibleKeys(items: EbookTocItem[], prefix = "toc"): string[] {
  const out: string[] = [];
  items.forEach((item, index) => {
    const key = `${prefix}-${index}`;
    if (item.subitems?.length) {
      out.push(key, ...collectCollapsibleKeys(item.subitems, key));
    }
  });
  return out;
}

function filterTocTree(items: EbookTocItem[], query: string): EbookTocItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const out: EbookTocItem[] = [];
  for (const item of items) {
    const matchedChildren = item.subitems?.length ? filterTocTree(item.subitems, q) : [];
    if (item.label.toLowerCase().includes(q) || matchedChildren.length > 0) {
      out.push({
        ...item,
        subitems: matchedChildren.length > 0 ? matchedChildren : item.subitems,
      });
    }
  }
  return out;
}

function TocTab({
  items,
  currentHref,
  annotations,
  onSelect,
}: {
  items: EbookTocItem[];
  currentHref: string | null;
  annotations: EbookAnnotation[];
  onSelect: (href: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const allCollapsible = useMemo(() => collectCollapsibleKeys(items), [items]);
  const visibleItems = useMemo(() => filterTocTree(items, query), [items, query]);
  const annCountByTitle = useMemo(() => {
    const map = new Map<string, number>();
    for (const ann of annotations) {
      const key = ann.chapterTitle.trim();
      if (key) map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [annotations]);

  if (items.length === 0) {
    return (
      <p className="text-tau-sm text-ink-3 px-2 py-8 text-center">{pdfText("outline.empty")}</p>
    );
  }
  const allCollapsed = allCollapsible.length > 0 && collapsed.size >= allCollapsible.length;
  const toggleAll = () => {
    setCollapsed(allCollapsed ? new Set() : new Set(allCollapsible));
  };
  const toggle = (key: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const renderNodes = (list: EbookTocItem[], depth: number, prefix: string) =>
    list.map((item, index) => {
      const key = `${prefix}-${index}`;
      const hasChildren = Boolean(item.subitems?.length);
      const isCollapsed = !query.trim() && collapsed.has(key);
      const baseHref = item.href?.split("#")[0] ?? "";
      const active =
        Boolean(currentHref) &&
        Boolean(baseHref) &&
        (currentHref === item.href || currentHref?.split("#")[0] === baseHref);
      const annCount = annCountByTitle.get(item.label.trim()) ?? 0;
      return (
        <div key={key}>
          <div
            className={cn(
              "group flex items-center gap-1 rounded-[7px] pr-1.5 transition-colors",
              active
                ? "bg-selected text-accent-text font-medium"
                : "text-ink-2 hover:bg-hover hover:text-ink-1"
            )}
            style={{ paddingLeft: `${Math.min(depth, 4) * 12 + 4}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={() => toggle(key)}
                className="text-ink-3 hover:text-ink-1 grid size-5 shrink-0 place-items-center rounded"
              >
                {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
              </button>
            ) : (
              <span className="w-5 shrink-0" />
            )}
            <button
              type="button"
              onClick={() => item.href && onSelect(item.href)}
              className="text-tau-sm min-w-0 flex-1 truncate py-1.5 text-left"
              title={item.label}
            >
              {item.label}
            </button>
            {annCount > 0 && (
              <span
                title={pdfText("file.annotations", { count: annCount })}
                className="text-tau-micro text-ink-3 flex shrink-0 items-center gap-1 tabular-nums"
              >
                <span className="bg-accent/70 size-1.5 rounded-full" />
                {annCount}
              </span>
            )}
          </div>
          {hasChildren && !isCollapsed && renderNodes(item.subitems!, depth + 1, key)}
        </div>
      );
    });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <Input
          size="sm"
          lead={Search}
          clearable
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={pdfText("outline.searchPlaceholder")}
          wrapperClassName="min-w-0 flex-1"
        />
        {allCollapsible.length > 0 && (
          <IconButton
            title={allCollapsed ? pdfText("outline.expandAll") : pdfText("outline.collapseAll")}
            onClick={toggleAll}
            className="size-7 shrink-0"
          >
            {allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
          </IconButton>
        )}
      </div>
      {visibleItems.length === 0 ? (
        <p className="text-tau-sm text-ink-3 px-2 py-6 text-center">
          {pdfText("outline.searchEmpty")}
        </p>
      ) : (
        <div className="flex flex-col gap-0.5">{renderNodes(visibleItems, 0, "toc")}</div>
      )}
    </div>
  );
}

function AnnotationsTab({
  annotations,
  onJump,
  onEditNote,
  onAsk,
  onDelete,
}: {
  annotations: EbookAnnotation[];
  onJump: (ann: EbookAnnotation) => void;
  onEditNote: (ann: EbookAnnotation) => void;
  onAsk: (ann: EbookAnnotation) => void;
  onDelete: (ann: EbookAnnotation) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AnnotationFilter>("all");

  const visible = useMemo(() => {
    const filtered = filterEbookAnnotations(annotations, filter);
    const q = query.trim().toLowerCase();
    const matched = q
      ? filtered.filter(
          a =>
            a.quoteText.toLowerCase().includes(q) ||
            a.chapterTitle.toLowerCase().includes(q) ||
            ebookNotePlainText(a.notes).toLowerCase().includes(q)
        )
      : filtered;
    return sortEbookAnnotations(matched);
  }, [annotations, filter, query]);

  return (
    <div className="flex flex-col gap-2.5">
      <Input
        size="sm"
        lead={Search}
        clearable
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder={pdfText("search.placeholder")}
      />
      <div className="flex flex-wrap items-center gap-1">
        {(["all", "notes"] as const).map(item => (
          <button
            key={item}
            type="button"
            onClick={() => setFilter(item)}
            className={cn(
              "text-tau-micro rounded-full px-2 py-0.5 transition-colors",
              filter === item
                ? "bg-selected text-accent-text font-medium"
                : "text-ink-2 hover:bg-hover"
            )}
          >
            {item === "all" ? pdfText("source.all") : pdfText("filter.hasNotes")}
          </button>
        ))}
        <span className="flex-1" />
        {PICKABLE_COLORS.map(color => (
          <button
            key={color}
            type="button"
            aria-label={color}
            onClick={() => setFilter(prev => (prev === color ? "all" : color))}
            className={cn(
              "size-4 rounded-full border transition-transform",
              COLOR_SPECS[color].swatch,
              filter === color
                ? "border-ink-1 scale-110"
                : "border-transparent opacity-70 hover:opacity-100"
            )}
          />
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="text-tau-sm text-ink-3 px-2 py-8 text-center">
          {annotations.length === 0
            ? pdfText("annotation.emptySelectHint")
            : pdfText("empty.filtered")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {visible.map(ann => {
            const note = ebookNotePlainText(ann.notes);
            const pct = Math.round(Math.max(0, Math.min(1, ann.progress)) * 100);
            return (
              <div
                key={ann.id}
                onClick={() => onJump(ann)}
                className="group border-line-2 hover:bg-hover cursor-pointer rounded-[10px] border p-2.5 transition-colors"
              >
                <div
                  className={cn(
                    "text-tau-sm text-ink-1 line-clamp-3 border-l-[3px] pl-2 leading-snug",
                    COLOR_SPECS[ann.color]?.border ?? "border-tag-4"
                  )}
                >
                  {ann.quoteText || "（批注）"}
                </div>
                {note && (
                  <p className="text-tau-meta text-ink-2 mt-1.5 line-clamp-3 whitespace-pre-wrap">
                    {note}
                  </p>
                )}
                <div className="text-tau-micro text-ink-3 mt-2 flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate">
                    {ann.chapterTitle || `Ch.${ann.spineIndex + 1}`} · {pct}%
                  </span>
                  <div
                    className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100"
                    onClick={e => e.stopPropagation()}
                  >
                    <IconButton
                      title={pdfText("note.write")}
                      onClick={() => onEditNote(ann)}
                      className="size-6"
                    >
                      <MessageSquare size={12.5} strokeWidth={1.75} />
                    </IconButton>
                    <IconButton
                      title={pdfText("chat.ask")}
                      onClick={() => onAsk(ann)}
                      className="size-6"
                    >
                      <MessageCircle size={12.5} strokeWidth={1.75} />
                    </IconButton>
                    <IconButton
                      title={pdfText("action.delete")}
                      onClick={() => onDelete(ann)}
                      className="hover:text-danger size-6"
                    >
                      <Trash2 size={12.5} strokeWidth={1.75} />
                    </IconButton>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function BookmarksTab({
  bookmarks,
  onAdd,
  onJump,
  onDelete,
}: {
  bookmarks: EbookBookmark[];
  onAdd: () => void;
  onJump: (bm: EbookBookmark) => void;
  onDelete: (bm: EbookBookmark) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Button variant="secondary" size="sm" icon={Plus} onClick={onAdd} className="w-full">
        {pdfText("bookmark.add")}
      </Button>
      {bookmarks.length === 0 ? (
        <p className="text-tau-sm text-ink-3 px-2 py-8 text-center">{pdfText("bookmark.empty")}</p>
      ) : (
        bookmarks.map(bm => {
          const pct = Math.round(Math.max(0, Math.min(1, bm.progress)) * 100);
          return (
            <div
              key={bm.id}
              onClick={() => onJump(bm)}
              className="group border-line-2 hover:bg-hover flex cursor-pointer items-start gap-2 rounded-[9px] border p-2.5 transition-colors"
            >
              <Bookmark size={14} className="text-accent mt-0.5 shrink-0" strokeWidth={1.75} />
              <div className="min-w-0 flex-1">
                <div className="text-tau-sm text-ink-1 truncate font-medium">
                  {bm.chapterTitle || `Ch.${bm.spineIndex + 1}`}
                </div>
                {bm.excerpt && (
                  <p className="text-tau-micro text-ink-2 mt-0.5 line-clamp-2">{bm.excerpt}</p>
                )}
                <div className="text-tau-micro text-ink-3 mt-1 tabular-nums">{pct}%</div>
              </div>
              <IconButton
                title={pdfText("action.delete")}
                onClick={e => {
                  e.stopPropagation();
                  onDelete(bm);
                }}
                className="hover:text-danger size-6 shrink-0 opacity-0 group-hover:opacity-100"
              >
                <Trash2 size={12.5} strokeWidth={1.75} />
              </IconButton>
            </div>
          );
        })
      )}
    </div>
  );
}

function RelatedTab({
  related,
  onOpenChat,
  onOpenDoc,
  onOpenWhiteboard,
  onCreateCard,
  onCreateArticle,
  onCreateProjectDoc,
  onLinkExistingDoc,
  onCreateWhiteboard,
  onLinkExistingWhiteboard,
}: {
  related: EbookRelatedItems;
  onOpenChat: (chatId: string) => void;
  onOpenDoc: (kind: "card" | "article" | "project-item", id: number) => void;
  onOpenWhiteboard: (id: number) => void;
  onCreateCard: () => void;
  onCreateArticle: () => void;
  onCreateProjectDoc: () => void;
  onLinkExistingDoc: () => void;
  onCreateWhiteboard: () => void;
  onLinkExistingWhiteboard: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between px-1">
          <span className="text-tau-micro text-ink-3 font-medium">
            {pdfText("links.documents")} ({related.documents.length})
          </span>
          <Menu
            align="end"
            trigger={
              <IconButton title={pdfText("links.addDocument")} className="size-6">
                <Plus size={13} strokeWidth={1.8} />
              </IconButton>
            }
          >
            <Menu.Item icon={<Layers size={14} />} onSelect={onCreateCard}>
              {pdfText("links.newCard")}
            </Menu.Item>
            <Menu.Item icon={<FileText size={14} />} onSelect={onCreateArticle}>
              {pdfText("links.newArticle")}
            </Menu.Item>
            <Menu.Item icon={<FolderKanban size={14} />} onSelect={onCreateProjectDoc}>
              {pdfText("links.newProjectDoc")}
            </Menu.Item>
            <Menu.Separator />
            <Menu.Item icon={<Link2 size={14} />} onSelect={onLinkExistingDoc}>
              {pdfText("links.linkExistingDoc")}
            </Menu.Item>
          </Menu>
        </div>
        {related.documents.length === 0 ? (
          <p className="text-tau-micro text-ink-3 px-1 py-1.5">{pdfText("links.emptyDocs")}</p>
        ) : (
          related.documents.map(doc => {
            const DocIcon =
              doc.kind === "card" ? Layers : doc.kind === "article" ? FileText : FolderKanban;
            return (
              <button
                key={`${doc.kind}:${doc.id}`}
                type="button"
                onClick={() => onOpenDoc(doc.kind, doc.id)}
                className="text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 flex items-center gap-2 rounded-[7px] px-2 py-1.5 text-left"
              >
                <DocIcon size={14} className="text-ink-3 shrink-0" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate">{doc.title}</span>
              </button>
            );
          })
        )}
      </section>

      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between px-1">
          <span className="text-tau-micro text-ink-3 font-medium">
            {pdfText("links.whiteboards")} ({related.whiteboards.length})
          </span>
          <Menu
            align="end"
            trigger={
              <IconButton title={pdfText("links.addWhiteboard")} className="size-6">
                <Plus size={13} strokeWidth={1.8} />
              </IconButton>
            }
          >
            <Menu.Item icon={<Presentation size={14} />} onSelect={onCreateWhiteboard}>
              {pdfText("links.newWhiteboard")}
            </Menu.Item>
            <Menu.Item icon={<Link2 size={14} />} onSelect={onLinkExistingWhiteboard}>
              {pdfText("links.linkExistingWhiteboard")}
            </Menu.Item>
          </Menu>
        </div>
        {related.whiteboards.length === 0 ? (
          <p className="text-tau-micro text-ink-3 px-1 py-1.5">
            {pdfText("links.emptyWhiteboards")}
          </p>
        ) : (
          related.whiteboards.map(wb => (
            <button
              key={wb.id}
              type="button"
              onClick={() => onOpenWhiteboard(wb.id)}
              className="text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 flex items-center gap-2 rounded-[7px] px-2 py-1.5 text-left"
            >
              <Presentation size={14} className="text-ink-3 shrink-0" strokeWidth={1.75} />
              <span className="min-w-0 flex-1 truncate">{wb.title}</span>
            </button>
          ))
        )}
      </section>

      <section className="flex flex-col gap-1">
        <div className="px-1">
          <span className="text-tau-micro text-ink-3 font-medium">
            {pdfText("links.chats")} ({related.chats.length})
          </span>
        </div>
        {related.chats.length === 0 ? (
          <p className="text-tau-micro text-ink-3 px-1 py-1.5">{pdfText("links.emptyChats")}</p>
        ) : (
          related.chats.map(chat => (
            <button
              key={chat.id}
              type="button"
              onClick={() => onOpenChat(chat.id)}
              className="text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 flex items-center gap-2 rounded-[7px] px-2 py-1.5 text-left"
            >
              <MessageCircle size={14} className="text-ink-3 shrink-0" strokeWidth={1.75} />
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>
            </button>
          ))
        )}
      </section>
    </div>
  );
}
