/**
 * 卡片库主视图 · 一整张纸：
 * 纸顶工具栏（标题 / 当前标签 + 摘要 + 页内搜索 + 导入 / 新建）→ 纸内三视图（卡片墙 / 列表 / 表格）。
 *
 * 筛选：标签在侧栏「卡片库」入口的子项里（CardsNav 层级树，页面参数 id），页内不放标签树；
 * 顶栏搜索走主进程混合召回（FTS + 向量）并集本地即时匹配（AI 标题 / 标签 / 预览块），
 * 三视图共用同一数据源收窄——卡片墙按相关性平铺，列表默认相关性排布并可点列头重排，
 * 表格经 CardDatabaseView 外部查询收窄数据源（表内自带搜索保留做列筛选）。
 *
 * 视图分工：卡片墙 = 等高网格 + 时间分组 + 行级虚拟滚动（本域实现）；
 * 列表 = 平铺行 + 列头排序；
 * 表格 = 既有 CardDatabaseView（Database 组件）复用。图谱已移到全局知识地图（KL-022）。
 * 视图切换在标题栏面包屑（「卡片库 / [卡片墙 ▾]」，usePageBreadcrumb 注入）。
 * 卡面 / 列表行 ⇄ 预览弹窗 ⇄ 详情页的纸走共享元素形变；表格视图不形变。
 */

import { getContentDeleteSafety } from "@/commands/content";
import { getPublicShareContentStatus } from "@/commands/public-share";
import { loadDeleteSafety, assertDeleteSafety } from "@/features/shared/list/deleteSafety";
import type { BatchDeleteFailure } from "../../../../shared/batch-deletion";
import { useCardsI18n } from "../i18n";
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePage, usePageBreadcrumb, usePageParams } from "@/page/PageProvider";
import { morph, queryActivePageMorph } from "@/page/morph";
import { useFindOwner } from "@/components/GlobalFindBar/findOwner";
import {
  Import,
  Layers,
  ListChecks,
  Loader2,
  Plus,
  Search,
  X,
  type LucideProps,
} from "lucide-react";
import type { Descendant } from "slate";
import type { ContentSessionTarget } from "@tau/collaboration";
import "../cards.css";
import { type ICard } from "@/types";
import { isElectron } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";
import PresentationMode from "@/components/PresentationMode";
import CardDatabaseView from "../components/CardDatabaseView";
import { ContentDocumentImageExportModal } from "@/components/ContentExportModal/ContentDocumentImageExportModal";
import EpubExportModal from "@/components/EpubExportModal";
import { PdfExportModal } from "@/components/PdfExportModal";
import { getScopedCard, openCardInNewWindow } from "@/commands/card";
import { getVideoDeleteImpact } from "@/commands/video-source";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { Button, Input, Loading, Spinner, cn, toast } from "@tau/ui";
import { videoNoteShareTranslator } from "@/features/video-note-share/i18n";
import { BatchDeleteBar, BatchDeleteDialog } from "@/features/shared/list/BatchControls";
import { useBatchSelection } from "@/features/shared/list/useBatchSelection";
import { useListI18n } from "@/features/shared/list/i18n";
import {
  bucketByTimeGroups,
  cardDetailKey,
  filterCards,
  sortCards,
  useCardDetail,
  useCardSearch,
  useCardsFeed,
  useCardsMutations,
} from "../queries";
import { mergeCardSearch } from "../searchModel";
import { CardWallList } from "../components/CardWallList";
import { CardListView } from "../components/CardListView";
import { CardPreviewDialog } from "../components/CardPreviewDialog";
import { CardViewSwitcher } from "../components/CardViewSwitcher";
import { CreateCardDialog } from "../components/CreateCardDialog";
import type { CardFilter, CardItemActions, CardSelection } from "../types";
import { useCardListOrder } from "../useCardListOrder";
import { cardMorphKey } from "../morph";
import {
  DEFAULT_CARDS_PREFERENCES,
  useCardsPreferencesStore,
  type CardsViewMode,
} from "../preferences";
import { cardTitle as titleOfCard } from "@/utils/card-title";
import { exportContentAsWord, exportContentAsMarkdown } from "@/services/content-transfer";
import { useTransferStore } from "@/app/transferStore";
import { useImportDrop } from "@/features/transfer/useImportDrop";

/** 悬停预取的新鲜期：鼠标在墙上来回划过时不重复读取 */
const PREFETCH_STALE_MS = 30_000;
const BATCH_IMPACT_COMMANDS = {
  getVideoDeleteImpact,
  getContentDeleteSafety,
  getPublicShareContentStatus,
};

const SearchSpinner = forwardRef<SVGSVGElement, Omit<LucideProps, "ref">>(
  ({ className, ...props }, ref) => (
    <Loader2 ref={ref} {...props} className={cn(className, "animate-spin")} />
  )
);
SearchSpinner.displayName = "SearchSpinner";

export function CardsView() {
  const { t, locale } = useCardsI18n();
  const { t: tList } = useListI18n();
  const { navigator } = usePage();
  const params = usePageParams<{ id?: string }>();
  const tag = params.id ?? "";
  const feed = useCardsFeed();
  const mutations = useCardsMutations();
  const queryClient = useQueryClient();
  const databaseName = useSettingStore(state => state.setting.database.active);
  const { commands: impactCommands } = useDatabaseCommands(BATCH_IMPACT_COMMANDS, databaseName);

  const [search, setSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const trimmedSearch = search.trim();
  const cardSearch = useCardSearch(search);

  useEffect(() => {
    setSearch("");
  }, [databaseName]);

  const storedPreferences = useCardsPreferencesStore(state => state.byDatabase[databaseName]);
  const updatePreferences = useCardsPreferencesStore(state => state.update);
  const { view, listSort } = { ...DEFAULT_CARDS_PREFERENCES, ...storedPreferences };
  const filter = useMemo<CardFilter>(() => ({ tag }), [tag]);
  const setView = useCallback(
    (next: CardsViewMode) => updatePreferences(databaseName, { view: next }),
    [updatePreferences, databaseName]
  );
  const clearTag = () => navigator.push("cards", { id: "" });
  const resetScrollKey = `${tag}\n${trimmedSearch}`;
  const [previewCardId, setPreviewCardId] = useState<number | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [creating, setCreating] = useState(false);
  const [batchDeleteTargets, setBatchDeleteTargets] = useState<ICard[] | null>(null);
  const deleteCards = batchDeleteTargets ?? [];
  const [presenting, setPresenting] = useState<ICard | null>(null);
  const [exportingImage, setExportingImage] = useState<ContentSessionTarget | null>(null);
  const [exportingEpub, setExportingEpub] = useState<ICard | null>(null);
  const [exportingPdf, setExportingPdf] = useState<ICard | null>(null);

  useFindOwner(
    () => {
      const input = searchInputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    },
    previewCardId === null && !creating && presenting === null
  );

  /* sorted = 排序全集（表格 allCards），tagFiltered = 标签过滤，searchResult = 并入顶栏搜索 */
  const sorted = useMemo(() => sortCards(feed.cards), [feed.cards]);
  const tagFiltered = useMemo(() => filterCards(feed.cards, filter), [feed.cards, filter]);
  const searchResult = useMemo(
    () => mergeCardSearch(tagFiltered, trimmedSearch, cardSearch.hits),
    [tagFiltered, trimmedSearch, cardSearch.hits]
  );
  const filtered = searchResult.cards;
  const searchActive = Boolean(trimmedSearch);
  const listOrder = useCardListOrder(filtered, listSort, trimmedSearch);
  const filtering = Boolean(tag || searchActive);
  const searchCardIds = useMemo(
    () => (searchActive ? filtered.map(card => card.id) : null),
    [searchActive, filtered]
  );
  /* 摘要跟随筛选：筛选中读命中集，否则读全集 */
  const summaryCards = filtering ? filtered : feed.cards;
  const totalWords = useMemo(
    () => summaryCards.reduce((sum, card) => sum + card.count, 0),
    [summaryCards]
  );

  /* Shift 区间连选按当前视图的视觉呈现顺序排列 */
  const orderedVisibleIds = useMemo(() => {
    if (view === "list") {
      return listOrder.rows.map(c => c.id);
    }
    if (searchActive) return filtered.map(c => c.id);
    const tops = filtered.filter(c => c.isTop);
    const grouped = bucketByTimeGroups(filtered).flatMap(g => g.cards);
    return [...tops, ...grouped].map(c => c.id);
  }, [view, searchActive, filtered, listOrder.rows]);

  const batchSelection = useBatchSelection(orderedVisibleIds, {
    shortcutsEnabled:
      view !== "database" &&
      previewCardId === null &&
      !creating &&
      presenting === null &&
      batchDeleteTargets === null,
    scopeKey: databaseName,
    onRequestDelete: (): void => setBatchDeleteTargets(selectedCards),
  });

  const selectedCards = useMemo(
    () => filtered.filter(card => batchSelection.selected.has(card.id)),
    [filtered, batchSelection.selected]
  );
  const selectedWords = useMemo(
    () => selectedCards.reduce((sum, card) => sum + card.count, 0),
    [selectedCards]
  );
  const selectedPinnedCount = useMemo(
    () => selectedCards.filter(card => card.isTop).length,
    [selectedCards]
  );
  const cardSelection = useMemo<CardSelection>(
    () => ({
      selecting: batchSelection.selecting,
      selected: batchSelection.selected,
      onToggle: batchSelection.toggle,
      onToggleGroup: batchSelection.toggleGroup,
      onToggleAll: batchSelection.toggleAll,
    }),
    [
      batchSelection.selecting,
      batchSelection.selected,
      batchSelection.toggle,
      batchSelection.toggleGroup,
      batchSelection.toggleAll,
    ]
  );
  /* 弹窗基准卡 = 单卡全量按需拉取（列表缓存只有预览块，弹窗可编辑需全文） */
  const previewCardQuery = useCardDetail(previewCardId);
  const previewCard = previewCardId == null ? null : (previewCardQuery.data ?? null);

  /* 标题栏面包屑（usePageBreadcrumb）：「卡片库 / [视图速切器]」——node 须 useMemo 稳定化 */
  const breadcrumbNode = useMemo(
    () => (
      <span className="text-tau-meta text-ink-2 flex min-w-0 items-center gap-1">
        <span className="px-1.5 py-0.5">{t("title")}</span>
        <span className="text-ink-3">/</span>
        <CardViewSwitcher value={view} onChange={setView} />
      </span>
    ),
    [view, setView, t]
  );
  usePageBreadcrumb("cards", breadcrumbNode);

  const handleDatabaseDelete = async (cardId: number) => {
    await mutations.remove.mutateAsync(cardId);
    if (previewCardId === cardId) setPreviewCardId(null);
  };

  /* 导出 / 演示需要全文：经单卡详情键按需取（与弹窗共用缓存），列表预览块不承载全文 */
  const requireFullCard = async (card: ICard): Promise<ICard | null> => {
    if (!databaseName) return null;
    try {
      return await queryClient.fetchQuery({
        queryKey: cardDetailKey(databaseName, card.id),
        queryFn: () => getScopedCard(databaseName, card.id),
      });
    } catch {
      toast.error(t("load.failed"));
      return null;
    }
  };

  /* 形变定位：卡面在本页（激活页）内按 key 找；预览卡体内容就绪才算可形变 */
  const cardElement = (id: number) => queryActivePageMorph(cardMorphKey(id));
  const openPreviewElement = () =>
    previewRef.current?.dataset.state === "open" ? previewRef.current : null;

  const openPreview = (card: ICard) =>
    morph({
      from: cardElement(card.id),
      update: () => setPreviewCardId(card.id),
      to: openPreviewElement,
    });

  /* 原卡还在（未被删、在视口内）才缩回，否则弹窗照常淡出 */
  const closePreview = () => {
    const id = previewCardId;
    morph({
      from: id !== null && cardElement(id) ? openPreviewElement() : null,
      update: () => setPreviewCardId(null),
      to: () => (id === null ? null : cardElement(id)),
    });
  };

  /* 从预览进入时由弹窗卡体形变，卡面「进入详情」直接由卡形变；收起预览与 push 同批 */
  const openDetail = (card: ICard) =>
    morph({
      from: openPreviewElement() ?? cardElement(card.id),
      update: () => {
        setPreviewCardId(null);
        navigator.push("card-detail", { id: card.id });
      },
      to: () => queryActivePageMorph(cardMorphKey(card.id)),
    });

  const actions: CardItemActions = {
    onOpen: openPreview,
    onPrefetch: card => {
      if (!databaseName) return;
      void queryClient.prefetchQuery({
        queryKey: cardDetailKey(databaseName, card.id),
        queryFn: () => getScopedCard(databaseName, card.id),
        staleTime: PREFETCH_STALE_MS,
      });
    },
    onOpenDetail: openDetail,
    onToggleTop: card => mutations.toggleTop.mutate({ card, isTop: !card.isTop }),
    onPresent: card => {
      void requireFullCard(card).then(full => full && setPresenting(full));
    },
    onDelete: card => setBatchDeleteTargets([card]),
    onSelect: card => batchSelection.enterWith(card.id),
    onExportWord: card => {
      void requireFullCard(card).then(
        full =>
          full &&
          exportContentAsWord({
            title: titleOfCard(full) || `卡片 #${full.id}`,
            content: full.content,
            contentId: full.contentId,
          })
      );
    },
    onExportMarkdown: card => {
      void requireFullCard(card).then(full => {
        if (!full) return;
        void exportContentAsMarkdown({
          title: String(full.id),
          content: full.content,
          contentId: full.contentId,
        });
      });
    },
    onExportImage: card => {
      setExportingImage({ contentId: card.contentId, sourceType: "card", sourceId: card.id });
    },
    onExportEpub: card => {
      void requireFullCard(card).then(full => full && setExportingEpub(full));
    },
    onExportPdf: card => {
      void requireFullCard(card).then(full => full && setExportingPdf(full));
    },
    ...(isElectron && databaseName
      ? { onOpenWindow: (card: ICard) => void openCardInNewWindow(databaseName, card.id) }
      : {}),
  };

  /* 导入与新建共用数据库作用域，切库后中止旧任务。 */
  const importDrop = useImportDrop("card");
  const handleImport = async () => {
    useTransferStore.getState().openImportWizard({ target: "card" });
  };

  if (feed.loading) return <Loading />;
  if (feed.error)
    return (
      <div role="alert" className="flex flex-col items-center gap-3 py-20">
        <p className="text-danger">{t("load.error", { error: feed.error })}</p>
        <Button onClick={feed.refresh}>{t("retry")}</Button>
      </div>
    );

  const cardTitle = (card: ICard | null) =>
    card ? titleOfCard(card, 20) || `卡片 #${card.id}` : "";

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1760px] min-w-0 flex-col px-4 pt-1 pb-4">
      {/* 一整张纸：工具栏固定在纸顶，视图在纸内滚动 */}
      <div
        className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden"
        {...importDrop.dropProps}
      >
        {importDrop.overlay}
        {/* 工具栏：标题 / 当前标签 + 摘要 + 导入 / 新建 */}
        <div className="mt-5 mb-2 flex h-10 flex-none items-center gap-3 px-8">
          <h1 className="text-tau-title-lg shrink-0 font-semibold tracking-[-0.01em] whitespace-nowrap">
            {t("title")}
          </h1>
          {tag && (
            <button
              type="button"
              title={t("filter.clear")}
              onClick={clearTag}
              className="bg-selected text-accent-text inline-flex h-6 max-w-[200px] shrink-0 items-center gap-1 rounded-full pr-1.5 pl-2.5 text-[12px] font-medium"
            >
              <span className="truncate">{tag}</span>
              <X className="size-3 shrink-0" strokeWidth={2} />
            </button>
          )}
          <span className="text-tau-meta text-ink-2 w-0 flex-1 truncate whitespace-nowrap tabular-nums">
            {t(filtering ? "summary.filtered" : "summary.all", { cards: "\uFFFC", words: "\uFFFD" })
              .split(/([\uFFFC\uFFFD])/)
              .map((part, index) =>
                part === "\uFFFC" || part === "\uFFFD" ? (
                  <b key={index} className="text-ink-1 font-semibold">
                    {(part === "\uFFFC" ? summaryCards.length : totalWords).toLocaleString(locale)}
                  </b>
                ) : (
                  part
                )
              )}
          </span>
          <Input
            ref={searchInputRef}
            size="sm"
            lead={cardSearch.searching ? SearchSpinner : Search}
            clearable
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Escape") {
                if (search) {
                  e.stopPropagation();
                  setSearch("");
                } else {
                  e.currentTarget.blur();
                }
              }
            }}
            placeholder={t("search.placeholder")}
            // 输入框自身不贡献最小宽度，窄窗口下随标题栏收缩
            className="w-0"
            wrapperClassName="w-auto max-w-[240px] flex-[0_1_240px]"
          />
          {/* 批量选择切换：常态不占卡片内空间，点此或 ⌘/Shift 点击卡片进入多选 */}
          {view !== "database" && filtered.length > 0 && (
            <Button
              onClick={batchSelection.toggleMode}
              variant="ghost"
              size="sm"
              icon={ListChecks}
              className={cn(
                "shrink-0 whitespace-nowrap",
                batchSelection.selecting && "bg-selected text-accent-text hover:bg-selected"
              )}
            >
              {tList("batch.toggle")}
            </Button>
          )}
          {/* 导入：带文字的次要按钮（同文章页），不用「下载」语义的裸图标 */}
          <Button
            onClick={() => void handleImport()}
            variant="secondary"
            size="sm"
            icon={Import}
            title={t("import.title")}
            className="shrink-0 whitespace-nowrap"
          >
            {t("import.action")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={Plus}
            className="shrink-0 whitespace-nowrap"
            onClick={() => setCreating(true)}
          >
            {t("create")}
          </Button>
        </div>

        {view !== "database" && (
          <BatchDeleteBar
            open={batchSelection.selecting}
            count={selectedCards.length}
            selectedLabel={t("batch.selected", { count: selectedCards.length })}
            summary={
              <>
                {t("batch.summaryWords", { words: selectedWords.toLocaleString(locale) })}
                {selectedPinnedCount > 0 && (
                  <> {t("batch.summaryPinned", { count: selectedPinnedCount })}</>
                )}
              </>
            }
            allSelected={
              orderedVisibleIds.length > 0 &&
              orderedVisibleIds.every(id => batchSelection.selected.has(id))
            }
            selectAllLabel={tList("batch.selectAll", { count: orderedVisibleIds.length })}
            onToggleAll={batchSelection.toggleAll}
            onDelete={() => setBatchDeleteTargets(selectedCards)}
            onExit={batchSelection.clear}
            className="px-8"
          />
        )}

        {/* 主体三视图：卡片墙与列表共用空态 */}
        {(view === "wall" || view === "list") && (
          <div className="flex min-h-0 flex-1 flex-col pr-8 pb-4 pl-8">
            {filtered.length === 0 ? (
              searchActive && cardSearch.searching ? (
                <div className="text-ink-3 flex flex-col items-center gap-2.5 px-0 py-20 text-center text-[13px]">
                  <Spinner className="size-4" />
                  <span>{t("search.searching")}</span>
                </div>
              ) : filtering ? (
                <CardsNoMatch
                  query={trimmedSearch}
                  tag={tag}
                  onClearSearch={() => {
                    setSearch("");
                    searchInputRef.current?.focus();
                  }}
                  onClearTag={clearTag}
                />
              ) : (
                <div className="flex flex-col items-center gap-2 px-0 py-20 text-center">
                  <Layers className="text-ink-3 size-6" strokeWidth={1.75} />
                  <p className="text-ink-2 text-[15px] font-medium">{t("empty.title")}</p>
                  <p className="text-ink-3 text-[12.5px]">{t("empty.hint")}</p>
                </div>
              )
            ) : view === "list" ? (
              <CardListView
                cards={listOrder.rows}
                sort={listSort}
                relevanceOrder={listOrder.relevanceOrder}
                onSortChange={next => {
                  listOrder.overrideSort();
                  updatePreferences(databaseName, { listSort: next });
                }}
                actions={actions}
                selection={cardSelection}
                resetScrollKey={resetScrollKey}
                searchQuery={trimmedSearch || undefined}
                matchSnippets={searchActive ? searchResult.snippets : undefined}
              />
            ) : (
              <CardWallList
                cards={filtered}
                actions={actions}
                selection={cardSelection}
                resetScrollKey={resetScrollKey}
                flat={searchActive}
                searchQuery={trimmedSearch || undefined}
                matchSnippets={searchActive ? searchResult.snippets : undefined}
              />
            )}
          </div>
        )}
        {view === "database" && (
          <div className="flex min-h-0 flex-1 flex-col">
            <CardDatabaseView
              databaseName={databaseName}
              bare
              cards={sorted}
              tag={tag}
              searchCardIds={searchCardIds}
              onCardClick={card => setPreviewCardId(card.id)}
              onOpenCreateCard={() => setCreating(true)}
              onDeleteCard={handleDatabaseDelete}
              onUpdateCard={(id, patch) => mutations.patch.mutateAsync({ id, patch })}
            />
          </div>
        )}
      </div>

      {/* 浮层：预览（编辑） / 新建 / 删除确认 / 演示 / 导出×3 */}
      <CardPreviewDialog
        ref={previewRef}
        open={previewCardId !== null}
        card={previewCard}
        error={previewCardQuery.error?.message}
        onRetry={() => void previewCardQuery.refetch()}
        actions={actions}
        onOpenChange={open => {
          if (!open) closePreview();
        }}
      />
      <CreateCardDialog open={creating} onClose={() => setCreating(false)} />
      <BatchDeleteDialog
        open={batchDeleteTargets !== null}
        onOpenChange={open => !open && setBatchDeleteTargets(null)}
        title={
          deleteCards.length > 1
            ? t("batch.deleteTitle", { count: deleteCards.length })
            : t("action.delete")
        }
        context={t("title")}
        previewTitles={deleteCards.map(card => cardTitle(card))}
        totalCount={deleteCards.length}
        loadImpact={async () => {
          const safety = await loadDeleteSafety(
            impactCommands,
            deleteCards.map(item => ({ kind: "card", id: item.id, contentId: item.contentId ?? 0 }))
          );
          const contentIds = [...new Set(deleteCards.map(card => card.contentId).filter(Boolean))];
          const impacts = await Promise.all(
            contentIds.map(id => impactCommands.getVideoDeleteImpact({ kind: "content", id }))
          );
          const videoTotal = impacts.reduce(
            (sum, item) => ({
              retainedContents: sum.retainedContents + item.retainedContents,
              sharedNotes: sum.sharedNotes + item.sharedNotes,
              references: sum.references + item.references,
            }),
            { retainedContents: 0, sharedNotes: 0, references: 0 }
          );
          const linkTotal = deleteCards.reduce((sum, card) => sum + card.linkCount, 0);
          const dangerPoints = [
            t("batch.impactMain", {
              count: deleteCards.length,
              words: deleteCards.reduce((sum, item) => sum + item.count, 0).toLocaleString(locale),
            }),
          ];
          if (deleteCards.some(item => item.isTop)) {
            dangerPoints.push(
              t("batch.impactPinned", { count: deleteCards.filter(item => item.isTop).length })
            );
          }
          if (linkTotal > 0) {
            dangerPoints.push(t("batch.impactLinks", { count: linkTotal }));
          }
          if (videoTotal.retainedContents > 0) {
            dangerPoints.push(videoNoteShareTranslator.t("delete.videoKeepsBody"));
          }
          if (videoTotal.sharedNotes > 0) {
            dangerPoints.push(
              videoNoteShareTranslator.t("delete.sharedNotes", { count: videoTotal.sharedNotes })
            );
          }
          if (videoTotal.references > 0) {
            dangerPoints.push(
              videoNoteShareTranslator.t("delete.videoReferences", { count: videoTotal.references })
            );
          }
          return {
            dangerPoints,
            ...safety,
            safeTitle: tList("batch.unaffectedTitle"),
            isDanger: true,
          };
        }}
        onExecute={async (onProgress, retryIds) => {
          const targets = retryIds
            ? deleteCards.filter(card => retryIds.includes(card.id))
            : deleteCards;
          await assertDeleteSafety(
            impactCommands,
            targets.map(item => item.contentId ?? 0)
          );
          const succeededIds = new Set<number>();
          const failed: BatchDeleteFailure[] = [];
          for (let index = 0; index < targets.length; index++) {
            const card = targets[index];
            try {
              await mutations.remove.mutateAsync(card.id);
              succeededIds.add(card.id);
              if (previewCardId === card.id) setPreviewCardId(null);
            } catch (error) {
              failed.push({
                id: card.id,
                title: cardTitle(card),
                reason: error instanceof Error ? error.message : t("delete.failed"),
              });
            }
            onProgress(index + 1, targets.length);
          }
          if (failed.length > 0) {
            batchSelection.replaceSelected(
              failed.map(item => Number(item.id)),
              true
            );
          } else {
            batchSelection.clear();
          }
          return { succeededCount: succeededIds.size, failed };
        }}
        onCompleted={count => {
          toast.success(count > 1 ? t("batch.deleted", { count }) : t("delete.success"));
        }}
      />

      {presenting && (
        <PresentationMode
          content={presenting.content as Descendant[]}
          onExit={() => setPresenting(null)}
        />
      )}
      <ContentDocumentImageExportModal
        open={exportingImage !== null}
        onClose={() => setExportingImage(null)}
        source={exportingImage ?? undefined}
      />
      <EpubExportModal
        open={exportingEpub !== null}
        onClose={() => setExportingEpub(null)}
        content={exportingEpub?.content ?? []}
        title={cardTitle(exportingEpub)}
      />
      <PdfExportModal
        visible={exportingPdf !== null}
        onClose={() => setExportingPdf(null)}
        content={exportingPdf?.content ?? []}
        title={cardTitle(exportingPdf)}
      />
    </div>
  );
}

function CardsNoMatch({
  query,
  tag,
  onClearSearch,
  onClearTag,
}: {
  query: string;
  tag: string;
  onClearSearch(): void;
  onClearTag(): void;
}) {
  const { t } = useCardsI18n();
  const renderQuerySentence = (template: string) =>
    template.split("\uFFFC").flatMap((part, index) =>
      index === 0
        ? [part]
        : [
            <mark key={index} className="bg-accent-soft text-accent-text rounded-[4px] px-1">
              {query}
            </mark>,
            part,
          ]
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-8 pb-10 text-center">
      <p className="text-ink-1 text-[15px] font-semibold">
        {query && tag
          ? renderQuerySentence(t("empty.queryInTag", { tag, query: "\uFFFC" }))
          : query
            ? renderQuerySentence(t("empty.query", { query: "\uFFFC" }))
            : t("empty.tag")}
      </p>
      {query && <p className="text-tau-meta text-ink-3">{t("empty.queryHint")}</p>}
      <div className="mt-3 flex gap-2">
        {query && (
          <Button variant="secondary" size="sm" onClick={onClearSearch}>
            {t("filter.clearSearch")}
          </Button>
        )}
        {tag && (
          <Button variant={query ? "primary" : "secondary"} size="sm" onClick={onClearTag}>
            {query ? t("filter.searchAll") : t("filter.showAll")}
          </Button>
        )}
      </div>
    </div>
  );
}
