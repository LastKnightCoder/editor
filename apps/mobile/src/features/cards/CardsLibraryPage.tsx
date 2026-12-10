// 卡片库页：全量卡片浏览（虚拟化无限列表）。
// 与首页分离：首页只保留仪表盘 + 最近卡片预览，完整列表在这里。

import { useMobileCardsI18n } from "./i18n";
import { useRef } from "react";
import { useEdgeFade } from "../../hooks/useScrollState";
import { Plus, Search } from "lucide-react";
import { MOBILE_AI_ENABLED } from "../../config/aiFeature";
import { useWindowClass } from "../../router/windowClass";
import { HeaderQuickCreateButton } from "../../components/HeaderQuickCreateButton";
import { CardsPage } from "./CardsPage";

type CardsLibraryPageProps = {
  onOpenSearch: () => void;
  onCreateCard: () => void;
  onPreviewCard: (cardId: number) => void;
  isPreviewOpen: boolean;
  cards: Parameters<typeof CardsPage>[0]["cards"];
  queryState: Parameters<typeof CardsPage>[0]["queryState"];
  totalPages: number;
  isLoadingCards: boolean;
  setQueryState: Parameters<typeof CardsPage>[0]["setQueryState"];
  refreshCards: Parameters<typeof CardsPage>[0]["refreshCards"];
};

export function CardsLibraryPage(props: CardsLibraryPageProps) {
  const { t, locale } = useMobileCardsI18n();
  const windowClass = useWindowClass();
  const useGlobalHeaderCreate = MOBILE_AI_ENABLED && windowClass === "compact";
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEdgeFade(scrollRef);
  const contentRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="bg-page relative flex h-full flex-col">
      <header className="mx-auto flex w-full max-w-[1120px] items-center justify-between px-[18px] pt-[calc(20px+var(--mobile-safe-top))]">
        <div>
          <h1 className="text-ink-1 text-2xl font-extrabold tracking-tight">{t("title")}</h1>
          <p className="text-ink-2 mt-1 text-[12.5px]">
            {props.isLoadingCards && (props.cards?.total ?? 0) === 0
              ? t("loading")
              : t("count", {
                  count: props.cards?.total ?? 0,
                  amount: (props.cards?.total ?? 0).toLocaleString(locale),
                })}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={props.onOpenSearch}
            aria-label={t("search")}
            className="bg-surface text-ink-2 shadow-card grid h-[42px] w-[42px] place-items-center rounded-[15px] transition-transform duration-200 active:scale-88"
          >
            <Search size={20} strokeWidth={1.9} aria-hidden="true" />
          </button>
          {useGlobalHeaderCreate ? (
            <HeaderQuickCreateButton />
          ) : (
            <button
              type="button"
              onClick={props.onCreateCard}
              aria-label={t("create")}
              className="bg-surface text-ink-2 shadow-card grid h-[42px] w-[42px] place-items-center rounded-[15px] transition-transform duration-200 active:scale-88"
            >
              <Plus size={21} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <div
        ref={scrollRef}
        className="edge-fade-scroll dock-pad scrollbar-hide flex-1 overflow-y-auto overscroll-y-contain"
      >
        <div ref={contentRef} className="mx-auto mt-3 w-full max-w-[1120px] px-[18px]">
          <CardsPage
            cards={props.cards}
            queryState={props.queryState}
            totalPages={props.totalPages}
            isLoadingCards={props.isLoadingCards}
            isPreviewOpen={props.isPreviewOpen}
            onPreviewCard={props.onPreviewCard}
            setQueryState={props.setQueryState}
            refreshCards={props.refreshCards}
            scrollContainerRef={scrollRef}
            scrollContentRef={contentRef}
          />
        </div>
      </div>
    </div>
  );
}

export default CardsLibraryPage;
