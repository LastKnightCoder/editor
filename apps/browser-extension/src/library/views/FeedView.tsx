import { Highlighter, Search } from "lucide-react";
import { HIGHLIGHT_COLORS, type LibraryFeedItem } from "@tau/shared/browser-companion";
import { FilterPill, Input } from "@tau/ui";
import { useAnnotationToCard, useLibraryFeed, type FeedFilter } from "../queries";
import { AnnotationItem, Dot, EmptyState, LoadMore } from "./parts";
import { formatTime } from "../helpers";
import { useLibraryI18n } from "../i18n";

/** 全部标注：跨页面按时间倒序平铺，连续同页的归在一个页面标题下 */
export function FeedView({
  filter,
  query,
  online,
  canToCard = true,
  onQuery,
  onFilter,
  onOpenPage,
}: {
  filter: FeedFilter;
  query: string;
  online: boolean;
  canToCard?: boolean;
  onQuery: (query: string) => void;
  onFilter: (filter: FeedFilter) => void;
  onOpenPage: (url: string) => void;
}) {
  const context = useLibraryI18n();
  const { t, locale } = context;
  const feed = useLibraryFeed(filter, online);
  const toCard = useAnnotationToCard(online && canToCard);
  const items = feed.data?.pages.flatMap(page => page.items) ?? [];
  const total = feed.data?.pages[0]?.total ?? 0;

  const handleToCard = (item: LibraryFeedItem) =>
    toCard.convert({
      url: item.url,
      annotationId: item.id,
      connectionId: item.connectionId,
      text: item.text,
      note: item.note,
    });

  return (
    <main className="bg-surface min-h-0 flex-1 overflow-y-auto">
      <header className="border-line-2 bg-surface sticky top-0 z-[1] border-b px-9 pt-6 pb-4">
        <h1 className="text-tau-title-lg text-ink-1 font-serif font-bold">{t("view.feed")}</h1>
        <p className="text-tau-sm text-ink-3 mt-1">
          {t("feed.summary", { amount: total.toLocaleString(locale) })}
          {!online && t("feed.offline")}
        </p>
        <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
          <Input
            lead={Search}
            clearable
            size="sm"
            wrapperClassName="w-[240px]"
            placeholder={t("feed.search")}
            value={query}
            onChange={event => onQuery(event.target.value)}
          />
          <FilterPill
            active={!filter.color}
            label={t("feed.allColors")}
            onClick={() => onFilter({ ...filter, color: undefined })}
          />
          {HIGHLIGHT_COLORS.map(color => (
            <FilterPill
              key={color}
              active={filter.color === color}
              label={t(`color.${color}`)}
              icon={<Dot color={color} />}
              onClick={() =>
                onFilter({
                  ...filter,
                  color: filter.color === color ? undefined : color,
                })
              }
            />
          ))}
          <FilterPill
            active={!!filter.noted}
            label={t("feed.noted")}
            onClick={() => onFilter({ ...filter, noted: filter.noted ? undefined : true })}
          />
        </div>
      </header>
      <div className="px-9 pt-2 pb-10">
        {feed.isPending ? null : items.length === 0 ? (
          <EmptyState icon={<Highlighter size={22} strokeWidth={1.6} />}>
            {online || filter.color || filter.noted || filter.query
              ? t("feed.noResults")
              : t("feed.noCache")}
          </EmptyState>
        ) : (
          items.map((item, index) => (
            <div key={`${item.url}\n${item.id}`}>
              {(index === 0 || items[index - 1].url !== item.url) && (
                <button
                  type="button"
                  onClick={() => onOpenPage(item.url)}
                  className="text-tau-sm text-ink-2 hover:text-accent-text mt-4 flex max-w-full items-center gap-1.5 font-semibold"
                >
                  <span className="truncate">{item.title || item.url}</span>
                </button>
              )}
              <AnnotationItem
                url={item.url}
                item={item}
                footer={<span>{formatTime(item.createdAt, context)}</span>}
                busy={toCard.busy.has(item.id)}
                onToCard={canToCard ? () => void handleToCard(item) : undefined}
              />
            </div>
          ))
        )}
        <LoadMore
          hasMore={!!feed.hasNextPage}
          loading={feed.isFetchingNextPage}
          onClick={() => void feed.fetchNextPage()}
        />
      </div>
    </main>
  );
}
