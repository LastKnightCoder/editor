import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Copy, Highlighter, NotebookPen, PencilLine } from "lucide-react";
import {
  HIGHLIGHT_COLORS,
  type HighlightColor,
  type WebAnnotation,
  type WebPageSummary,
} from "@tau/shared/browser-companion";
import { Button, FilterPill, toast } from "@tau/ui";
import {
  annotationsToMarkdown,
  copyMarkdown,
  formatAnnotations,
  sortAnnotationsByPosition,
} from "../../shared/annotations-export";
import { callBackground } from "../../shared/extension-page";
import type { LocalNotePage } from "../local";
import {
  useAnnotationToCard,
  usePageAnnotations,
  usePageNoteContext,
  useRenamePage,
} from "../queries";
import { AnnotationItem, Badge, Dot, SiteMark } from "./parts";
import { formatTime, openArchive, openCard, openPage, pageLabel } from "../helpers";
import { useLibraryI18n, libraryErrorText } from "../i18n";

function PageTitle({ page, canRename }: { page: WebPageSummary; canRename: boolean }) {
  const { t } = useLibraryI18n();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const rename = useRenamePage();
  // 回车 / Esc 之后输入框卸载可能再触发一次 blur，同一轮编辑只结算一次
  const settled = useRef(false);

  const startEditing = () => {
    settled.current = false;
    setText(page.title);
    setEditing(true);
  };

  const cancel = () => {
    settled.current = true;
    setEditing(false);
  };

  const submit = (title: string) => {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    const next = title.trim();
    // 没改动，或在没改过名时清空，都不必写
    if (next === page.title || (!next && !page.renamed)) return;
    rename.mutate(
      { url: page.url, title: next },
      { onError: error => toast.error(libraryErrorText(error, "rename.failed")) }
    );
  };

  const titleClass = "text-tau-title-lg text-ink-1 font-serif font-bold leading-snug";
  return (
    <>
      {editing ? (
        <input
          aria-label={t("rename.name")}
          autoFocus
          value={text}
          maxLength={500}
          onChange={event => setText(event.target.value)}
          onFocus={event => event.target.select()}
          onBlur={() => submit(text)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") submit(text);
            if (event.key === "Escape") cancel();
          }}
          className={`${titleClass} border-accent bg-surface rounded-tau-sm mt-2 -ml-1.5 w-full border px-1.5 outline-none focus-visible:shadow-[var(--tau-focus-ring)]`}
        />
      ) : (
        <h1 className="mt-2">
          <button
            type="button"
            disabled={!canRename}
            title={canRename ? t("rename.click") : undefined}
            onClick={startEditing}
            className={`${titleClass} enabled:hover:bg-hover rounded-tau-sm group -ml-1.5 inline-flex items-baseline gap-2 px-1.5 text-left`}
          >
            {pageLabel(page)}
            {canRename && (
              <PencilLine
                size={15}
                strokeWidth={1.8}
                className="text-ink-3 flex-none opacity-0 group-hover:opacity-100"
              />
            )}
          </button>
        </h1>
      )}
      <p className="text-tau-sm text-ink-3 mt-1 flex items-center gap-2 empty:hidden">
        {editing ? (
          t("rename.hint")
        ) : page.renamed ? (
          <>
            <span className="min-w-0 truncate">
              {t("rename.original", { title: page.pageTitle || t("none") })}
            </span>
            {canRename && (
              <button
                type="button"
                className="text-accent-text flex-none"
                onClick={() => {
                  settled.current = false;
                  submit("");
                }}
              >
                {t("rename.restore")}
              </button>
            )}
          </>
        ) : canRename ? null : (
          t("rename.offline")
        )}
      </p>
    </>
  );
}

export function PageDetail({
  page,
  canRename,
  canToCard = true,
  canNoteContext = canRename,
  notes,
  onWriteNote,
}: {
  page: WebPageSummary;
  canRename: boolean;
  canToCard?: boolean;
  canNoteContext?: boolean;
  notes: LocalNotePage | undefined;
  onWriteNote: () => void;
}) {
  const context = useLibraryI18n();
  const { t, locale } = context;
  const hasDraft = Boolean(notes && notes.draft !== null);
  const annotations = usePageAnnotations(page.url);
  const noteContext = usePageNoteContext(page.url, canNoteContext);
  const toCard = useAnnotationToCard(canRename && canToCard);
  const savedNoteCards = noteContext.data
    ? noteContext.data.cards.map(card => ({
        cardId: card.cardId,
        savedAt: card.savedAt,
        preview: card.preview,
        tags: card.tags,
        isTop: card.isTop,
        connectionId: card.connectionId ?? noteContext.data?.connectionId,
      }))
    : (notes?.saved ?? []);
  const appending = useRef(false);
  const [adding, setAdding] = useState(false);
  const [colorFilter, setColorFilter] = useState<HighlightColor | null>(null);
  const [notedOnly, setNotedOnly] = useState(false);

  useEffect(() => {
    setColorFilter(null);
    setNotedOnly(false);
  }, [page.url]);

  const items = sortAnnotationsByPosition(annotations.data ?? []);
  const availableColors = HIGHLIGHT_COLORS.filter(color =>
    items.some(item => item.color === color)
  );
  const filtering = Boolean(colorFilter || notedOnly);
  const visibleItems = items.filter(
    item =>
      (!colorFilter || item.color === colorFilter) && (!notedOnly || Boolean(item.note.trim()))
  );
  const noted = items.filter(item => item.note.trim()).length;
  const convertedCards = new Map<number, WebAnnotation>();
  for (const item of items) {
    for (const cardId of item.cardIds ?? (item.cardId ? [item.cardId] : []))
      convertedCards.set(cardId, item);
  }

  const handleToCard = (item: WebAnnotation) =>
    toCard.convert({
      url: page.url,
      title: page.pageTitle,
      annotationId: item.id,
      connectionId: item.connectionId,
      text: item.text,
      note: item.note,
    });

  const handleCopyMarkdown = async () => {
    try {
      await copyMarkdown(
        annotationsToMarkdown({ title: pageLabel(page), url: page.url }, visibleItems, t("source"))
      );
      toast.success(t("page.copiedMd", { count: visibleItems.length }));
    } catch {
      toast.error(t("page.copyFailed"));
    }
  };

  const handleToNote = async () => {
    const { count, markdown } = formatAnnotations(visibleItems);
    if (!count || appending.current) return;
    appending.current = true;
    setAdding(true);
    try {
      await callBackground("note.append", { url: page.url, markdown });
      toast.success(t("page.toNoteDone", { count }));
      onWriteNote();
    } catch {
      toast.error(t("page.appendFailed"));
    } finally {
      appending.current = false;
      setAdding(false);
    }
  };

  const summary = [
    items.length
      ? t("annotations", { count: items.length, amount: items.length.toLocaleString(locale) })
      : null,
    noted ? t("comments", { count: noted, amount: noted.toLocaleString(locale) }) : null,
    notes?.saved.length
      ? t("cards", { count: notes.saved.length, amount: notes.saved.length.toLocaleString(locale) })
      : null,
    hasDraft ? t("hasDraft") : null,
  ].filter(Boolean);

  return (
    <main className="bg-surface @container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1040px] px-10 pt-7 pb-12">
        <header>
          <p className="text-tau-sm text-ink-3 flex min-w-0 items-center gap-1.5" title={page.url}>
            <SiteMark host={page.host} />
            <span className="truncate">{page.host.replace(/^www\./, "")}</span>
            {summary.length > 0 && (
              <>
                <span aria-hidden>·</span>
                <span className="flex-none">{summary.join(" · ")}</span>
              </>
            )}
          </p>
          <PageTitle key={page.url} page={page} canRename={canRename} />
          <div className="mt-4 flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="primary"
              icon={ArrowUpRight}
              onClick={() => openPage(page.url)}
            >
              {t("page.open")}
            </Button>
            <Button size="sm" icon={NotebookPen} onClick={onWriteNote}>
              {hasDraft ? t("page.continueNote") : t("page.writeNote")}
            </Button>
            {visibleItems.length > 0 && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={NotebookPen}
                  disabled={adding}
                  onClick={handleToNote}
                >
                  {filtering
                    ? t("page.toNoteCount", { count: visibleItems.length })
                    : t("page.toNote")}
                </Button>
                <Button size="sm" variant="ghost" icon={Copy} onClick={handleCopyMarkdown}>
                  {filtering
                    ? t("page.copyMdCount", { count: visibleItems.length })
                    : t("page.copyMd")}
                </Button>
              </>
            )}
          </div>
        </header>
        <div className="border-line-2 mt-6 grid grid-cols-1 gap-10 border-t pt-2 @min-[620px]:grid-cols-[minmax(0,1fr)_260px]">
          <section aria-label={t("page.annotations")}>
            <p className="text-tau-sm text-ink-3 mt-4 mb-2">{t("page.annotations")}</p>
            {items.length > 0 && (availableColors.length > 1 || noted > 0) && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <FilterPill
                  active={!filtering}
                  label={t("all")}
                  onClick={() => {
                    setColorFilter(null);
                    setNotedOnly(false);
                  }}
                />
                {availableColors.map(color => (
                  <FilterPill
                    key={color}
                    active={colorFilter === color}
                    label={t(`color.${color}`)}
                    icon={<Dot color={color} />}
                    onClick={() => setColorFilter(current => (current === color ? null : color))}
                  />
                ))}
                {noted > 0 && (
                  <FilterPill
                    active={notedOnly}
                    label={t("noted")}
                    onClick={() => setNotedOnly(value => !value)}
                  />
                )}
              </div>
            )}
            {annotations.isPending ? null : items.length === 0 ? (
              <p className="text-tau-meta text-ink-3 flex items-center gap-2 py-3">
                <Highlighter size={15} strokeWidth={1.8} className="flex-none" />
                {t("page.emptyAnnotations")}
              </p>
            ) : visibleItems.length === 0 ? (
              <p className="text-tau-meta text-ink-3 py-3">{t("page.noMatchingAnnotations")}</p>
            ) : (
              visibleItems.map(item => (
                <AnnotationItem
                  key={item.id}
                  url={page.url}
                  item={item}
                  busy={toCard.busy.has(item.id)}
                  onToCard={canToCard ? () => void handleToCard(item) : undefined}
                />
              ))
            )}
          </section>
          <aside>
            {page.archives && page.archives.length > 0 && (
              <div className="mb-4">
                <p className="text-tau-sm text-ink-3 mt-4 mb-2">{t("archivedSection")}</p>
                {page.archives.map(item => {
                  const targetLabel = item.containerTitle
                    ? `${t(`archive.${item.target}`)} · ${item.containerTitle}`
                    : t(`archive.${item.target}`);
                  const metaParts = [
                    item.engine === "llm"
                      ? t("archive.ai")
                      : item.engine === "smart"
                        ? t("archive.quick")
                        : null,
                    item.translated ? t("archive.translated") : null,
                  ].filter(Boolean);
                  return (
                    <button
                      key={`${item.target}:${item.entityId}:${item.containerId ?? ""}`}
                      type="button"
                      onClick={() =>
                        openArchive({
                          target: item.target,
                          entityId: item.entityId,
                          containerId: item.containerId,
                          connectionId: item.connectionId,
                        })
                      }
                      className="border-line-1 hover:bg-surface-hover rounded-tau-md mb-2 block w-full border p-3 text-left"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <Badge tone="ok">{targetLabel}</Badge>
                        <span className="text-tau-sm text-ink-3 flex-none">
                          {formatTime(item.updatedAt, context)}
                        </span>
                      </span>
                      {item.title && (
                        <span className="text-tau-meta text-ink-1 mt-2 line-clamp-2 block font-medium">
                          {item.title}
                        </span>
                      )}
                      {metaParts.length > 0 && (
                        <span className="text-tau-micro text-ink-3 mt-1 block">
                          {metaParts.join(" · ")}
                        </span>
                      )}
                      <span className="text-tau-sm text-accent-text mt-2 block">
                        {t("openTau")}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {convertedCards.size > 0 && (
              <div className="mb-4">
                <p className="text-tau-sm text-ink-3 mt-4 mb-2">{t("excerptCardsSection")}</p>
                {Array.from(convertedCards, ([cardId, item]) => (
                  <button
                    key={cardId}
                    type="button"
                    onClick={() => openCard(cardId, item.connectionId)}
                    className="border-line-1 hover:bg-surface-hover rounded-tau-md mb-2 block w-full border p-3 text-left"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <Badge tone="ok">{t("cardBadge", { id: cardId })}</Badge>
                    </span>
                    <span className="text-tau-meta text-ink-1 mt-2 line-clamp-2 block">
                      {item.note || item.text}
                    </span>
                    <span className="text-tau-sm text-accent-text mt-2 block">{t("openTau")}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="mt-4 mb-2 flex items-center justify-between gap-2">
              <p className="text-tau-sm text-ink-3">{t("view.notes")}</p>
              {noteContext.data && <Badge tone="ok">{t("notes.synced")}</Badge>}
            </div>
            {notes && notes.draft !== null && (
              <button
                type="button"
                onClick={onWriteNote}
                className="border-line-1 hover:bg-surface-hover rounded-tau-md mb-2 block w-full border p-3 text-left"
              >
                <span className="flex items-center justify-between">
                  <Badge tone="warn">{t("draft")}</Badge>
                  <span className="text-tau-sm text-ink-3">
                    {notes.updatedAt ? formatTime(notes.updatedAt, context) : t("localOnly")}
                  </span>
                </span>
                <span className="text-tau-meta text-ink-1 mt-2 line-clamp-4">
                  {notes.draft || t("noText")}
                </span>
                <span className="text-tau-sm text-accent-text mt-2 block">{t("edit")}</span>
              </button>
            )}
            {savedNoteCards.map(card => (
              <button
                key={card.cardId}
                type="button"
                onClick={() => openCard(card.cardId, card.connectionId)}
                className="border-line-1 hover:bg-surface-hover rounded-tau-md mb-2 block w-full border p-3 text-left"
              >
                <span className="flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1.5">
                    <Badge tone="ok">{t("cardBadge", { id: card.cardId })}</Badge>
                    {card.isTop && (
                      <span className="text-tau-micro bg-accent-soft text-accent-text rounded px-1.5 py-0.5 font-medium">
                        {t("pinned")}
                      </span>
                    )}
                  </span>
                  <span className="text-tau-sm text-ink-3">
                    {formatTime(card.savedAt, context)}
                  </span>
                </span>
                <span className="text-tau-meta text-ink-1 mt-2 line-clamp-4">
                  {card.preview || t("noText")}
                </span>
                {card.tags && card.tags.length > 0 && (
                  <span className="mt-1.5 flex flex-wrap gap-1">
                    {card.tags.slice(0, 4).map(tag => (
                      <span
                        key={tag}
                        className="text-tau-micro bg-page text-ink-3 rounded px-1.5 py-0.5"
                      >
                        #{tag}
                      </span>
                    ))}
                  </span>
                )}
                <span className="text-tau-sm text-accent-text mt-2 block">{t("openTau")}</span>
              </button>
            ))}
            {!hasDraft && !savedNoteCards.length && (
              <button
                type="button"
                onClick={onWriteNote}
                className="text-tau-sm text-ink-3 border-line-1 hover:text-ink-2 hover:bg-surface-hover rounded-tau-md w-full border border-dashed p-3 text-center"
              >
                {t("page.emptyNote")}
              </button>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}
