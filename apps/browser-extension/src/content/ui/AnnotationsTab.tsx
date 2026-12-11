import { useActionsI18n } from "../actions.i18n";
import { ArrowUpRight, Copy, Highlighter, Layers, NotebookPen, Trash2 } from "lucide-react";
import { COMPANION_METHODS, HIGHLIGHT_COLORS } from "@tau/shared/browser-companion";
import { cn, IconButton } from "@tau/ui";
import { hostSupportsMethod } from "../../shared/compat";
import { HIGHLIGHT_HEX } from "../page/highlights";
import { useCompanion } from "../state/store";
import { useController } from "./context";
import { Swatch } from "./SelectionToolbar";

/** 本页标注：按页面顺序，颜色与批注筛选，点击滚到原文；支持单条转卡片、批量汇总到笔记与复制 Markdown */
export function AnnotationsTab() {
  const { t, locale } = useActionsI18n();
  const controller = useController();
  const annotations = useCompanion(state => state.annotations);
  const unlocated = useCompanion(state => state.unlocated);
  const filter = useCompanion(state => state.filter);
  const notedOnly = useCompanion(state => state.notedOnly);
  const status = useCompanion(state => state.status);
  const ready = status.state === "ready";
  const canToCard = !ready || hostSupportsMethod(status, COMPANION_METHODS.annotationsToCard);
  const converting = useCompanion(state => state.converting);
  const appending = useCompanion(state => state.appending);
  const filtering = Boolean(filter || notedOnly);
  const list = annotations.filter(
    item => (!filter || item.color === filter) && (!notedOnly || Boolean(item.note.trim()))
  );
  const missing = new Set(unlocated);

  return (
    <>
      <div className="flex items-center gap-1 px-4 pt-2 pb-1.5">
        <button
          type="button"
          onClick={() => useCompanion.setState({ filter: null, notedOnly: false })}
          className={cn(
            "text-tau-sm h-[26px] rounded-full px-2.5",
            filtering ? "text-ink-2 hover:bg-hover" : "bg-accent-soft text-accent-text"
          )}
        >
          {t("annotations.all")}
        </button>
        {HIGHLIGHT_COLORS.map(color => (
          <button
            key={color}
            type="button"
            aria-label={t(`highlight.${color}`)}
            aria-pressed={filter === color}
            onClick={() => useCompanion.setState({ filter: filter === color ? null : color })}
            className={cn(
              "grid size-[26px] place-items-center rounded-full",
              filter === color ? "bg-hover border-line-1 border" : "hover:bg-hover"
            )}
          >
            <Swatch color={color} size={14} />
          </button>
        ))}
        <button
          type="button"
          aria-pressed={notedOnly}
          onClick={() => useCompanion.setState(state => ({ notedOnly: !state.notedOnly }))}
          className={cn(
            "text-tau-sm ml-auto h-[26px] rounded-full px-2.5",
            notedOnly ? "bg-accent-soft text-accent-text" : "text-ink-2 hover:bg-hover"
          )}
        >
          {t("annotations.noted")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-0.5 pb-2">
        {list.length === 0 ? (
          <div className="text-tau-meta text-ink-3 flex h-full flex-col items-center justify-center px-6 py-10 text-center">
            <Highlighter size={22} strokeWidth={1.6} className="mb-2" />
            {notedOnly
              ? t("annotations.emptyFilter")
              : filter
                ? t("annotations.emptyColor")
                : t("annotations.empty")}
          </div>
        ) : (
          list.map(item => (
            <div
              key={item.id}
              className="hover:bg-hover group rounded-tau-sm relative flex w-full gap-2.5 px-2 py-2.5 text-left"
            >
              <button
                type="button"
                className="rounded-tau-sm absolute inset-0"
                aria-label={item.text || item.note}
                onClick={() => controller.locateAnnotation(item.id)}
              />
              <span
                className="w-[3px] flex-none rounded-sm"
                style={{
                  background: `color-mix(in srgb, ${HIGHLIGHT_HEX[item.color]} 75%, transparent)`,
                }}
              />
              <div className="pointer-events-none relative min-w-0 flex-1">
                <p className="text-tau-body-lg text-ink-1 line-clamp-3 font-serif">{item.text}</p>
                {item.note && (
                  <p className="text-tau-meta text-ink-2 mt-1 whitespace-pre-wrap">{item.note}</p>
                )}
                <div className="text-tau-micro text-ink-3 mt-1.5 flex flex-wrap items-center gap-2">
                  <span>
                    {missing.has(item.id)
                      ? t("annotations.missing")
                      : new Date(item.createdAt).toLocaleDateString(locale)}
                  </span>
                  {item.cardId !== undefined && (
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        const cardId = item.cardId;
                        if (cardId) controller.openCard(cardId, item.connectionId);
                      }}
                      className="bg-ok-soft text-ok rounded-tau-sm pointer-events-auto inline-flex items-center gap-0.5 px-1.5 py-0.5 font-medium hover:underline"
                    >
                      {t("annotations.cardBadge", { id: item.cardId })}
                      <ArrowUpRight size={10} strokeWidth={2} />
                    </button>
                  )}
                </div>
              </div>
              <div className="bg-surface border-line-1 shadow-lift pointer-events-none absolute right-2 bottom-2 flex items-center gap-0.5 rounded-[8px] border p-0.5 opacity-0 transition-opacity duration-150 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                {canToCard && (
                  <IconButton
                    disabled={converting.includes(item.id)}
                    aria-label={t("annotations.toCard")}
                    title={ready ? t("annotations.toCard") : t("toast.toCardOffline")}
                    className={cn(
                      "size-6 rounded-[6px]",
                      ready ? "text-accent-text" : "text-ink-3"
                    )}
                    onClick={event => {
                      event.stopPropagation();
                      void controller.annotationToCard(item.id);
                    }}
                  >
                    <Layers size={13} strokeWidth={1.85} />
                  </IconButton>
                )}
                <IconButton
                  aria-label={t("annotations.excerptOne")}
                  title={t("annotations.excerptOne")}
                  className="size-6 rounded-[6px]"
                  onClick={event => {
                    event.stopPropagation();
                    controller.excerptAnnotation(item.id);
                  }}
                >
                  <NotebookPen size={13} strokeWidth={1.8} />
                </IconButton>
                <IconButton
                  aria-label={t("annotation.delete")}
                  title={t("annotation.delete")}
                  className="hover:text-danger size-6 rounded-[6px]"
                  onClick={event => {
                    event.stopPropagation();
                    controller.removeAnnotation(item.id);
                  }}
                >
                  <Trash2 size={13} strokeWidth={1.8} />
                </IconButton>
              </div>
            </div>
          ))
        )}
      </div>
      <div className="border-line-2 text-tau-sm text-ink-3 flex flex-wrap items-center gap-1.5 border-t px-3.5 py-2.5">
        <span
          className={cn("size-1.5 flex-none rounded-full", ready ? "bg-ok" : "bg-ink-3")}
          title={ready ? t("annotations.synced") : t("annotations.local")}
        />
        <span className="truncate tabular-nums">
          {filtering
            ? `${list.length} / ${annotations.length}`
            : t("annotations.count", { count: annotations.length })}
        </span>
        <span className="flex-1" />
        {list.length > 0 && (
          <>
            <button
              type="button"
              disabled={appending}
              onClick={() => void controller.annotationsToNote(list)}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm text-tau-sm inline-flex h-7 items-center gap-1 px-2 transition-colors"
            >
              <NotebookPen size={13} strokeWidth={1.8} />
              {filtering
                ? t("annotations.toNoteCount", { count: list.length })
                : t("annotations.toNote")}
            </button>
            <button
              type="button"
              onClick={() => void controller.copyAnnotationsMarkdown(list)}
              className="bg-hover text-ink-1 hover:bg-press rounded-tau-sm text-tau-sm inline-flex h-7 items-center gap-1 px-2 font-medium transition-colors"
            >
              <Copy size={13} strokeWidth={1.8} />
              {filtering
                ? t("annotations.copyMdCount", { count: list.length })
                : t("annotations.copyMd")}
            </button>
          </>
        )}
      </div>
    </>
  );
}
