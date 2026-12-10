import {
  DEFAULT_FLASHCARD_SCHEDULE,
  MAX_DECK_DEPTH,
  buildTodayPlan,
  cardSuspensionPatch,
  extractCardSrs,
  extractDeckParentId,
  getDeckAncestors,
  getDeckSubtreeIds,
  getLeechCardIds,
  isCardBuried,
  resolveDeckSchedule,
  studyDayBounds,
} from "@tau/shared/flashcard-schedule";
// 卡组详情页：层级面包屑/子卡组入口 + 概要条 + 搁置条 + 搜索 + 状态/易忘筛选 + 卡片列表。
// 批量操作（长按 + 菜单叠加）：
// 长按任一卡 0.6s 或 ⋯ 菜单「批量管理」进入多选；底部纸面浮条见 CardBatchBar。

import {
  flashcardTranslator,
  flashcardCount,
  flashcardDisplayContext,
  useFlashcardI18n,
  type FlashcardMessageKey,
} from "./i18n";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronRight, EyeOff, Flame, MoreHorizontal, Plus } from "lucide-react";
import DeckIcon from "@tau/shared/deck-icon";
import { PageHeader } from "../../components/PageHeader";
import { SearchField } from "../../components/SearchField";
import { ActionSheet } from "../../components/ActionSheet";
import type { ActionSheetItem } from "../../components/ActionSheet";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { useEdgeFade, useEdgeFadeX } from "../../hooks/useScrollState";
import { useBackHandler } from "../../router";
import { toast } from "../../components/toast";
import { richTextPlainText, clampText } from "../../utils/richTextText";
import * as tauri from "../../services/tauri";
import {
  invalidateFlashcardQueries,
  useFlashcardCards,
  useFlashcardDecks,
  useFlashcardPlanCandidates,
  useFlashcardRetentionStats,
  useFlashcardSchedule,
  useFlashcardTodayUsage,
} from "./queries";
import { registerCustomReviewSession } from "./customStudyStore";
import { FLASHCARD_STATUS_MESSAGE, FLASHCARD_TYPE_META, formatDueTime } from "./constants";
import { CardBatchBar } from "./CardBatchBar";
import { CustomStudySheet } from "./CustomStudySheet";
import { DeckFormSheet } from "./DeckFormSheet";
import { RescheduleSheet } from "./RescheduleSheet";
import type { Flashcard, FlashcardStatus } from "./types";

type StatusFilter = "all" | FlashcardStatus | "buried" | "leech";

const STATUS_FILTERS: Array<{ key: StatusFilter; message: FlashcardMessageKey }> = [
  { key: "all", message: "ui.all" },
  { key: "new", message: FLASHCARD_STATUS_MESSAGE.new },
  { key: "learning", message: FLASHCARD_STATUS_MESSAGE.learning },
  { key: "review", message: FLASHCARD_STATUS_MESSAGE.review },
  { key: "suspended", message: FLASHCARD_STATUS_MESSAGE.suspended },
];

const LONG_PRESS_MS = 600;
const LONG_PRESS_CANCEL_PX = 10;

type FlashcardDeckPageProps = {
  deckId: number;
  onBack: () => void;
  onOpenDeck?: (deckId: number) => void;
  onOpenReview: (deckId: number, includeSubdecks?: boolean) => void;
  onOpenCustomReview?: (sessionId: string) => void;
  onEditCard: (cardId: number) => void;
  onCreateCard: (deckId: number) => void;
  onError: (error: unknown, fallback: string) => void;
};

export function FlashcardDeckPage({
  deckId,
  onBack,
  onOpenDeck,
  onOpenReview,
  onOpenCustomReview,
  onEditCard,
  onCreateCard,
  onError,
}: FlashcardDeckPageProps) {
  useFlashcardI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(scrollRef);
  const statusFilterRef = useRef<HTMLDivElement>(null);
  useEdgeFadeX(statusFilterRef);
  const decksQuery = useFlashcardDecks();
  const scheduleQuery = useFlashcardSchedule();
  const candidatesQuery = useFlashcardPlanCandidates();
  const allDecks = useMemo(() => decksQuery.data ?? [], [decksQuery.data]);
  const decksById = useMemo(() => new Map(allDecks.map(d => [d.id, d])), [allDecks]);
  const deck = decksById.get(deckId);
  const globalSchedule = scheduleQuery.data ?? DEFAULT_FLASHCARD_SCHEDULE;
  const todayUsageQuery = useFlashcardTodayUsage(globalSchedule.dayCutoffHour);
  const deckSchedule = useMemo(
    () => resolveDeckSchedule(globalSchedule, deck?.meta),
    [globalSchedule, deck?.meta]
  );
  const ancestors = useMemo(
    () => getDeckAncestors(allDecks, deckId).slice(0, -1),
    [allDecks, deckId]
  );
  const childDecks = useMemo(
    () => allDecks.filter(d => extractDeckParentId(d.meta) === deckId),
    [allDecks, deckId]
  );
  const subtreeDeckIds = useMemo(() => getDeckSubtreeIds(allDecks, deckId), [allDecks, deckId]);
  const [scopeMode, setScopeMode] = useState<"subtree" | "self">("subtree");
  const scopedDeckIds = useMemo(
    () => (childDecks.length > 0 && scopeMode === "subtree" ? subtreeDeckIds : [deckId]),
    [childDecks.length, scopeMode, subtreeDeckIds, deckId]
  );
  const deckDepth = ancestors.length + 1;
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [searchText, setSearchText] = useState("");
  const [customStudyOpen, setCustomStudyOpen] = useState(false);
  const [rescheduleIds, setRescheduleIds] = useState<number[] | null>(null);
  const [createSubDeckOpen, setCreateSubDeckOpen] = useState(false);
  const retentionQuery = useFlashcardRetentionStats(undefined, customStudyOpen);
  const now = Date.now();
  const plan = useMemo(
    () =>
      buildTodayPlan(
        candidatesQuery.data ?? [],
        allDecks,
        todayUsageQuery.data,
        globalSchedule,
        now
      ),
    [candidatesQuery.data, allDecks, todayUsageQuery.data, globalSchedule, now]
  );
  const cardsQuery = useFlashcardCards({ deckIds: scopedDeckIds });
  const allCards = useMemo(() => cardsQuery.data ?? [], [cardsQuery.data]);
  const leechIds = useMemo(
    () => new Set(getLeechCardIds(allCards, allDecks, globalSchedule)),
    [allCards, allDecks, globalSchedule]
  );
  const buriedCount = useMemo(
    () => allCards.filter(card => isCardBuried(card, now)).length,
    [allCards, now]
  );
  const counts = useMemo(() => {
    const byStatus = {
      all: 0,
      new: 0,
      learning: 0,
      review: 0,
      buried: 0,
      suspended: 0,
      leech: 0,
    } as Record<StatusFilter, number>;
    for (const card of allCards) {
      byStatus.all += 1;
      if (card.status in byStatus) byStatus[card.status as StatusFilter] += 1;
      if (isCardBuried(card, now)) byStatus.buried += 1;
      if (leechIds.has(card.id)) byStatus.leech += 1;
    }
    return byStatus;
  }, [allCards, leechIds, now]);
  const visibleFilters = useMemo(() => {
    const out = [...STATUS_FILTERS];
    if (counts.leech > 0 || filter === "leech") {
      out.push({ key: "leech", message: "ui.leech" as FlashcardMessageKey });
    }
    if (counts.buried > 0 || filter === "buried") {
      out.push({ key: "buried", message: "ui.buried" as FlashcardMessageKey });
    }
    return out;
  }, [counts.leech, counts.buried, filter]);
  const cards = useMemo(() => {
    let list = allCards;
    if (filter === "leech") {
      list = list.filter(card => leechIds.has(card.id));
    } else if (filter === "buried") {
      list = list.filter(card => isCardBuried(card, now));
    } else if (filter !== "all") {
      list = list.filter(card => card.status === filter);
    }
    const keyword = searchText.trim().toLowerCase();
    if (keyword) {
      list = list.filter(card =>
        `${richTextPlainText(card.prompt)}\n${richTextPlainText(card.detail)}`
          .toLowerCase()
          .includes(keyword)
      );
    }
    return list;
  }, [allCards, filter, searchText, leechIds, now]);

  // ── 批量多选（长按进入；菜单进入见 deckMenuItems）──
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const pressTimer = useRef<number | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const longPressFired = useRef(false);
  // 卸载时清理长按计时器：残留触发会在页面销毁后 setState
  useEffect(
    () => () => {
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    },
    []
  );

  const exitBatch = () => {
    setBatchMode(false);
    setSelected(new Set());
  };
  // 批量模式是页面内状态：返回手势先退出批量模式（消费返回），
  // 常规态放行正常弹栈——handler 内不调 goBack（并发守卫会拒绝嵌套调用）
  useBackHandler(() => {
    if (!batchMode) return false;
    exitBatch();
    return true;
  });
  const toggleSelected = (cardId: number) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  };
  const beginLongPress = (cardId: number, event: React.PointerEvent) => {
    if (batchMode) return;
    pressStart.current = { x: event.clientX, y: event.clientY };
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      longPressFired.current = true;
      setBatchMode(true);
      setSelected(new Set([cardId]));
    }, LONG_PRESS_MS);
  };
  const trackLongPress = (event: React.PointerEvent) => {
    if (!pressStart.current || pressTimer.current === null) return;
    const dx = event.clientX - pressStart.current.x;
    const dy = event.clientY - pressStart.current.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_CANCEL_PX) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };
  const cancelLongPress = () => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
    if (longPressFired.current) {
      // 长按已触发：吞掉紧随其后的本次 click 后复位；
      // 否则手指移出卡片再抬起（无 click）时标志残留，会吞掉下一次点击
      window.setTimeout(() => {
        longPressFired.current = false;
      }, 0);
    }
  };

  // ── 单卡操作 / 卡组管理 ──
  const [moreCard, setMoreCard] = useState<Flashcard | null>(null);
  const [deletingCard, setDeletingCard] = useState<Flashcard | null>(null);
  const [deckMenuOpen, setDeckMenuOpen] = useState(false);
  const [editDeckOpen, setEditDeckOpen] = useState(false);
  const [deletingDeck, setDeletingDeck] = useState(false);

  const toggleSuspendCard = async (target: Flashcard) => {
    const patch = cardSuspensionPatch(target, target.status !== "suspended");
    try {
      await tauri.flashcardUpdateCard(target.id, patch);
      invalidateFlashcardQueries();
      toast({
        type: "success",
        text:
          patch.status === "suspended"
            ? flashcardTranslator.t("ui.cardSuspended")
            : flashcardTranslator.t("ui.cardResumed"),
      });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotUpdateCardStatus"));
    }
  };

  const toggleBuryCard = async (target: Flashcard) => {
    const currentlyBuried = isCardBuried(target, Date.now());
    const nextUntil = currentlyBuried
      ? null
      : studyDayBounds(Date.now(), deckSchedule.dayCutoffHour).nextStartMs;
    try {
      const res = await tauri.flashcardBuryCard(target.id, nextUntil);
      invalidateFlashcardQueries();
      toast({
        type: "info",
        text: currentlyBuried
          ? flashcardCount("bury.unburied", 1)
          : flashcardTranslator.t("bury.cardSuccess"),
        duration: 4500,
        action: currentlyBuried
          ? undefined
          : {
              label: flashcardTranslator.t("ui.undo"),
              onClick: () => {
                void tauri
                  .flashcardBuryCard(target.id, res.previousBuriedUntil)
                  .then(() => invalidateFlashcardQueries())
                  .catch(err => onError(err, flashcardTranslator.t("ui.couldNotUndo")));
              },
            },
      });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotUpdateCardStatus"));
    }
  };

  const unburyAllInDeck = async () => {
    try {
      const count = await tauri.flashcardUnburyCards({ deckIds: scopedDeckIds });
      invalidateFlashcardQueries();
      if (count > 0) {
        toast({ type: "success", text: flashcardCount("bury.unburied", count) });
      }
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotUpdateCardStatus"));
    }
  };

  const moreItems: ActionSheetItem[] = moreCard
    ? [
        {
          label: flashcardTranslator.t("ui.editCard"),
          icon: "✎",
          onClick: () => {
            onEditCard(moreCard.id);
            setMoreCard(null);
          },
        },
        ...(moreCard.status !== "suspended"
          ? [
              {
                label: isCardBuried(moreCard, Date.now())
                  ? flashcardTranslator.t("ui.unbury")
                  : flashcardTranslator.t("ui.buryCard"),
                icon: isCardBuried(moreCard, Date.now()) ? "↺" : "⏳",
                onClick: () => {
                  const target = moreCard;
                  setMoreCard(null);
                  void toggleBuryCard(target);
                },
              },
            ]
          : []),
        {
          label: flashcardTranslator.t("ui.reschedule"),
          icon: "📅",
          onClick: () => {
            setRescheduleIds([moreCard.id]);
            setMoreCard(null);
          },
        },
        {
          label:
            moreCard.status === "suspended"
              ? flashcardTranslator.t("ui.resumeCard")
              : flashcardTranslator.t("ui.suspendCard"),
          icon: moreCard.status === "suspended" ? "▶" : "⏸",
          onClick: () => {
            const target = moreCard;
            setMoreCard(null);
            void toggleSuspendCard(target);
          },
        },
        {
          label: flashcardTranslator.t("ui.deleteCard"),
          icon: "🗑",
          danger: true,
          onClick: () => {
            setDeletingCard(moreCard);
            setMoreCard(null);
          },
        },
      ]
    : [];

  const subtreeTotalCount = useMemo(
    () => subtreeDeckIds.reduce((sum, id) => sum + (decksById.get(id)?.stats?.totalCards ?? 0), 0),
    [subtreeDeckIds, decksById]
  );
  const ownTotalCount = deck?.stats?.totalCards ?? 0;
  const dueCount =
    (scopeMode === "self" ? plan.byDeck : plan.bySubtree).get(deckId)?.queueIds.length ??
    scopedDeckIds.reduce((sum, id) => sum + (decksById.get(id)?.stats?.dueCards ?? 0), 0);
  const deckMenuItems: ActionSheetItem[] = [
    ...(onOpenCustomReview && allCards.length > 0
      ? [
          {
            label: flashcardTranslator.t("ui.customStudy"),
            icon: "✦",
            onClick: () => {
              setDeckMenuOpen(false);
              setCustomStudyOpen(true);
            },
          },
        ]
      : []),
    ...(deckDepth < MAX_DECK_DEPTH
      ? [
          {
            label: flashcardTranslator.t("ui.createSubDeck"),
            icon: "+",
            onClick: () => {
              setDeckMenuOpen(false);
              setCreateSubDeckOpen(true);
            },
          },
        ]
      : []),
    {
      label: flashcardTranslator.t("ui.manageCardsInBulk"),
      icon: "☑",
      desc: flashcardTranslator.t("ui.selectCardsToMoveChangeDifficultyOrDelete"),
      onClick: () => {
        setDeckMenuOpen(false);
        setBatchMode(true);
      },
    },
    ...(dueCount > 0
      ? [
          {
            label: flashcardTranslator.t("ui.startReview"),
            icon: "▶",
            desc: flashcardCount("count.dueCards", dueCount),
            onClick: () => {
              setDeckMenuOpen(false);
              onOpenReview(deckId, scopeMode !== "self");
            },
          },
        ]
      : []),
    {
      label: flashcardTranslator.t("ui.editDeck"),
      icon: "✎",
      onClick: () => {
        setDeckMenuOpen(false);
        // deck 可能仍在加载或已被同步删除：此时进表单会被当成新建态，误存出重复卡组
        if (!deck) {
          toast({
            type: "info",
            text: flashcardTranslator.t("ui.deckInformationIsNotReadyTryAgainShortly"),
          });
          return;
        }
        setEditDeckOpen(true);
      },
    },
    {
      label: flashcardTranslator.t("ui.deleteDeck"),
      icon: "🗑",
      danger: true,
      onClick: () => {
        setDeckMenuOpen(false);
        setDeletingDeck(true);
      },
    },
  ];

  const confirmDeleteCard = async () => {
    if (!deletingCard) return;
    try {
      await tauri.flashcardDeleteCard(deletingCard.id);
      invalidateFlashcardQueries();
      toast({ type: "success", text: flashcardTranslator.t("ui.cardDeleted") });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotDeleteCard"));
    } finally {
      setDeletingCard(null);
    }
  };

  const confirmDeleteDeck = async () => {
    try {
      await tauri.flashcardDeleteDeck(deckId);
      invalidateFlashcardQueries();
      toast({ type: "success", text: flashcardTranslator.t("ui.deckDeleted") });
      onBack();
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotDeleteDeck"));
    } finally {
      setDeletingDeck(false);
    }
  };

  const allSelected = batchMode && cards.length > 0 && selected.size === cards.length;

  return (
    <div className="mobile-kb-screen bg-page relative flex h-full flex-col">
      {/* 顶栏：常规 / 多选两态（mobile-topbar 补安全区，状态栏不再压住按钮） */}
      {batchMode ? (
        <div className="mobile-topbar flex min-h-14 flex-none items-center justify-between pr-2 pl-3">
          <button
            type="button"
            onClick={exitBatch}
            className="text-accent rounded-full px-2.5 py-2 text-[13.5px] font-extrabold"
          >
            {flashcardTranslator.t("ui.exitSelection")}
          </button>
          <div className="text-ink-1 text-[15px] font-extrabold">
            {flashcardCount("deck.selected", selected.size)}
          </div>
          <button
            type="button"
            onClick={() =>
              setSelected(allSelected ? new Set() : new Set(cards.map(card => card.id)))
            }
            className="text-accent rounded-full px-2.5 py-2 text-[13.5px] font-extrabold"
          >
            {allSelected
              ? flashcardTranslator.t("ui.deselectAll")
              : flashcardTranslator.t("ui.selectAll")}
          </button>
        </div>
      ) : (
        <PageHeader
          title={deck?.name ?? flashcardTranslator.t("ui.deck")}
          onBack={onBack}
          actions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={flashcardTranslator.t("ui.newFlashcard")}
                onClick={() => onCreateCard(deckId)}
                className="bg-surface text-ink-1 shadow-card grid h-9 w-9 place-items-center rounded-full active:scale-90"
              >
                <Plus size={18} />
              </button>
              <button
                type="button"
                aria-label={flashcardTranslator.t("ui.deckActions")}
                onClick={() => setDeckMenuOpen(true)}
                className="bg-surface text-ink-1 shadow-card grid h-9 w-9 place-items-center rounded-full active:scale-90"
              >
                <MoreHorizontal size={18} />
              </button>
            </div>
          }
        />
      )}

      {!batchMode ? (
        <>
          {/* 层级面包屑 */}
          {ancestors.length > 0 ? (
            <div className="text-ink-3 flex flex-none flex-wrap items-center gap-1 px-5 pb-2 text-[11.5px] font-bold">
              {ancestors.map(anc => (
                <span key={anc.id} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onOpenDeck?.(anc.id)}
                    className="active:text-accent"
                  >
                    {anc.name}
                  </button>
                  <ChevronRight size={12} />
                </span>
              ))}
              <span className="text-ink-1">{deck?.name}</span>
            </div>
          ) : null}

          {/* 概要 + 开始复习 */}
          <div className="flex-none px-5">
            <div className="bg-surface shadow-card flex items-center gap-3.5 rounded-[20px] p-3.5">
              <div className="bg-page text-ink-2 grid h-[46px] w-[46px] flex-none place-items-center rounded-[14px] text-[22px]">
                <DeckIcon emoji={deck?.emoji} className="size-[22px]" />
              </div>
              <div className="text-ink-2 min-w-0 flex-1 text-[12.5px] font-semibold">
                {flashcardTranslator.t("deck.totalDue", {
                  total: scopeMode === "self" ? ownTotalCount : subtreeTotalCount,
                  due: dueCount,
                })}
              </div>
              {dueCount > 0 ? (
                <button
                  type="button"
                  onClick={() => onOpenReview(deckId, scopeMode !== "self")}
                  className="shadow-lift text-ink-inverse flex-none rounded-[16px] px-4 py-2.5 text-[13px] font-extrabold active:scale-95"
                  style={{ background: "var(--tau-accent)" }}
                >
                  {flashcardTranslator.t("ui.startReview")}
                </button>
              ) : null}
            </div>
          </div>

          {/* 子卡组范围切换与快捷进入 */}
          {childDecks.length > 0 ? (
            <div
              className="flex flex-none gap-2 overflow-x-auto px-5 pt-2.5"
              style={{ scrollbarWidth: "none" }}
            >
              <button
                type="button"
                onClick={() => setScopeMode("subtree")}
                className={`flex-none rounded-full px-3 py-1.5 text-[12px] font-bold ${
                  scopeMode === "subtree"
                    ? "bg-ink-1 text-[var(--tau-ink-inverse)]"
                    : "bg-surface text-ink-2 shadow-card"
                }`}
              >
                {flashcardTranslator.t("ui.allSubDecks")} {subtreeTotalCount}
              </button>
              <button
                type="button"
                onClick={() => setScopeMode("self")}
                className={`flex-none rounded-full px-3 py-1.5 text-[12px] font-bold ${
                  scopeMode === "self"
                    ? "bg-ink-1 text-[var(--tau-ink-inverse)]"
                    : "bg-surface text-ink-2 shadow-card"
                }`}
              >
                {flashcardTranslator.t("ui.thisDeckOnly")} {ownTotalCount}
              </button>
              {childDecks.map(child => {
                const childSubTotal = getDeckSubtreeIds(allDecks, child.id).reduce(
                  (sum, id) => sum + (decksById.get(id)?.stats?.totalCards ?? 0),
                  0
                );
                return (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => onOpenDeck?.(child.id)}
                    className="bg-surface text-ink-1 shadow-card active:bg-hover flex flex-none items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-bold"
                  >
                    <DeckIcon emoji={child.emoji} className="size-3.5" />
                    <span>{child.name}</span>
                    <span className="text-ink-3 tabular-nums">{childSubTotal}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* 今日搁置横幅 */}
          {buriedCount > 0 ? (
            <div className="flex-none px-5 pt-2.5">
              <div className="bg-surface shadow-card flex items-center justify-between gap-2 rounded-[14px] px-3.5 py-2 text-[12px]">
                <span className="text-ink-2 flex items-center gap-1.5 font-semibold">
                  <EyeOff size={13} className="text-ink-3 flex-none" />
                  {flashcardCount("bury.banner", buriedCount)}
                </span>
                <button
                  type="button"
                  onClick={() => void unburyAllInDeck()}
                  className="text-accent flex-none font-extrabold active:opacity-70"
                >
                  {flashcardTranslator.t("ui.unburyAll")}
                </button>
              </div>
            </div>
          ) : null}

          {/* 卡片搜索 */}
          <div className="flex-none px-5 pt-3">
            <SearchField
              value={searchText}
              onValueChange={setSearchText}
              placeholder={flashcardTranslator.t("ui.searchCardsInThisDeck")}
            />
          </div>
          {/* 状态筛选：左右间距挂外层（同上方搜索框），滚动层只负责滚动与渐隐 */}
          <div className="flex-none px-5 pt-3 pb-1">
            <div
              ref={statusFilterRef}
              className="edge-fade-x-scroll flex gap-2 overflow-x-auto"
              style={{ scrollbarWidth: "none" }}
            >
              {visibleFilters.map(item => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setFilter(item.key)}
                  className={`flex-none rounded-full px-3.5 py-2 text-[13px] font-bold ${
                    filter === item.key
                      ? "bg-ink-1 text-[var(--tau-ink-inverse)]"
                      : "bg-surface text-ink-2 shadow-card"
                  }`}
                >
                  {flashcardTranslator.t(item.message)} {counts[item.key]}
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}

      {/* 卡片列表 */}
      <div
        ref={scrollRef}
        className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto"
        style={
          batchMode
            ? ({
                "--page-bottom-inset": "calc(96px + var(--mobile-screen-safe-bottom))",
              } as CSSProperties)
            : undefined
        }
      >
        <div className="flex flex-col gap-2.5 px-5 pt-2">
          {cardsQuery.isLoading ? (
            <div className="text-ink-3 py-6 text-center text-[13px] font-semibold">
              {flashcardTranslator.t("ui.loading")}
            </div>
          ) : cardsQuery.isError ? (
            <div className="border-line-1 text-ink-3 grid min-h-[120px] place-items-center rounded-[20px] border-2 border-dashed text-[13px] font-semibold">
              {flashcardTranslator.t("ui.couldNotLoad")}
              <button
                type="button"
                onClick={() => void cardsQuery.refetch()}
                className="text-accent ml-2 font-extrabold"
              >
                {flashcardTranslator.t("ui.retry")}
              </button>
            </div>
          ) : cards.length === 0 && searchText.trim() ? (
            <div className="border-line-1 text-ink-3 grid min-h-[120px] place-items-center rounded-[20px] border-2 border-dashed text-[13px] font-semibold">
              {flashcardTranslator.t("deck.noSearch", { query: searchText.trim() })}
            </div>
          ) : cards.length === 0 ? (
            <button
              type="button"
              onClick={() => onCreateCard(deckId)}
              className="border-line-1 text-ink-3 active:bg-hover grid min-h-[140px] place-items-center rounded-[20px] border-2 border-dashed text-[13.5px] font-extrabold"
            >
              {flashcardTranslator.t("ui.noCardsYet")}
              <br />
              {flashcardTranslator.t("ui.createAFlashcard")}
            </button>
          ) : (
            cards.map(card => {
              const isSelected = batchMode && selected.has(card.id);
              return (
                <div
                  key={card.id}
                  onContextMenu={event => event.preventDefault()}
                  onPointerDown={event => beginLongPress(card.id, event)}
                  onPointerMove={trackLongPress}
                  onPointerUp={cancelLongPress}
                  onPointerCancel={cancelLongPress}
                  onClick={() => {
                    if (longPressFired.current) {
                      // 长按选中后的松手 click，不再进入编辑
                      longPressFired.current = false;
                      return;
                    }
                    if (batchMode) toggleSelected(card.id);
                    else onEditCard(card.id);
                  }}
                  className={`active:bg-hover flex gap-3 rounded-[20px] p-4 ${
                    isSelected
                      ? "bg-accent-soft shadow-card"
                      : batchMode
                        ? "bg-surface shadow-card"
                        : "bg-surface shadow-card flex-col gap-2"
                  } ${card.status === "suspended" ? "opacity-60" : ""}`}
                  style={
                    isSelected ? { boxShadow: "inset 0 0 0 2px var(--tau-accent)" } : undefined
                  }
                >
                  {batchMode ? (
                    <span
                      className={`mt-1 grid h-6 w-6 flex-none place-items-center self-start rounded-full border-2 text-[12px] font-extrabold transition-colors ${
                        isSelected
                          ? "border-accent bg-accent text-ink-inverse"
                          : "border-[var(--tau-ink-3)] text-transparent"
                      }`}
                    >
                      ✓
                    </span>
                  ) : null}
                  <div className={batchMode ? "min-w-0 flex-1" : "contents"}>
                    <div className="flex items-center justify-between">
                      <span className="bg-tag-3-soft text-tag-3 rounded-full px-2.5 py-1 text-[10.5px] font-extrabold">
                        {flashcardTranslator.t(FLASHCARD_TYPE_META[card.type].labelKey)}
                      </span>
                      <span
                        className="flex items-center gap-1.5 text-[11.5px] font-bold"
                        style={{
                          color:
                            card.status === "suspended"
                              ? "var(--tau-ink-3)"
                              : card.dueTime <= Date.now()
                                ? "var(--tau-accent)"
                                : "var(--tau-ink-2)",
                        }}
                      >
                        <span
                          className="h-[7px] w-[7px] rounded-full"
                          style={{
                            background:
                              card.status === "suspended"
                                ? "var(--tau-ink-3)"
                                : card.dueTime <= Date.now()
                                  ? "var(--tau-accent)"
                                  : "var(--tau-ink-3)",
                          }}
                        />
                        {card.status === "suspended"
                          ? flashcardTranslator.t("ui.suspended2")
                          : isCardBuried(card, now)
                            ? flashcardTranslator.t("ui.buriedToday")
                            : card.status === "new"
                              ? flashcardTranslator.t("ui.new")
                              : formatDueTime(card.dueTime, flashcardDisplayContext())}
                      </span>
                    </div>
                    <div className="text-ink-1 line-clamp-2 text-[14px] leading-[1.55] font-semibold">
                      {clampText(richTextPlainText(card.prompt), 80) ||
                        flashcardTranslator.t("ui.blankCard")}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-3 flex min-w-0 items-center gap-1.5 truncate text-[11px] font-semibold">
                        {scopeMode === "subtree" &&
                        card.deckId !== deckId &&
                        decksById.get(card.deckId) ? (
                          <span className="bg-page text-ink-2 flex-none rounded-[6px] px-1.5 py-0.5 text-[10px] font-bold">
                            {decksById.get(card.deckId)?.name}
                          </span>
                        ) : null}
                        {leechIds.has(card.id) ? (
                          <span className="text-danger inline-flex flex-none items-center gap-0.5 font-extrabold">
                            <Flame size={11} />
                            {flashcardTranslator.t("leech.badge", {
                              lapses: extractCardSrs(card.data).lapses,
                            })}
                          </span>
                        ) : null}
                        <span className="truncate">
                          {card.tags.length > 0
                            ? card.tags
                                .slice(0, 3)
                                .map(tag => `#${tag}`)
                                .join(" ")
                            : "—"}
                        </span>
                      </span>
                      {batchMode ? null : (
                        <button
                          type="button"
                          aria-label={flashcardTranslator.t("ui.cardActions")}
                          onClick={event => {
                            event.stopPropagation();
                            setMoreCard(card);
                          }}
                          className="text-ink-3 active:bg-press -mr-1 grid h-7 w-7 place-items-center rounded-full"
                        >
                          <MoreHorizontal size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 批量操作条（含移动/暂停/难度/删除弹层） */}
      <CardBatchBar
        open={batchMode}
        deckId={deckId}
        selectedIds={selected}
        selectedCards={allCards.filter(card => selected.has(card.id))}
        onFinished={exitBatch}
      />

      <ActionSheet
        open={moreCard !== null}
        title={clampText(richTextPlainText(moreCard?.prompt ?? []), 16)}
        items={moreItems}
        onClose={() => setMoreCard(null)}
      />
      <ActionSheet
        open={deckMenuOpen}
        title={deck?.name}
        items={deckMenuItems}
        onClose={() => setDeckMenuOpen(false)}
      />
      <DeckFormSheet
        open={editDeckOpen}
        deck={deck ?? null}
        decks={allDecks}
        onClose={() => setEditDeckOpen(false)}
        onError={onError}
      />
      <DeckFormSheet
        open={createSubDeckOpen}
        deck={null}
        decks={allDecks}
        defaultParentId={deckId}
        onClose={() => setCreateSubDeckOpen(false)}
        onError={onError}
      />
      <CustomStudySheet
        open={customStudyOpen}
        initialDeckId={deckId}
        decks={allDecks}
        candidates={candidatesQuery.data ?? []}
        schedule={globalSchedule}
        recentWrongCardIds={retentionQuery.data?.recentWrongCardIds ?? []}
        onStart={launch => {
          const sid = registerCustomReviewSession(launch);
          onOpenCustomReview?.(sid);
        }}
        onClose={() => setCustomStudyOpen(false)}
      />
      <RescheduleSheet
        cardIds={rescheduleIds}
        onClose={() => setRescheduleIds(null)}
        onError={onError}
      />
      <MobileConfirmDialog
        open={deletingCard !== null}
        title={flashcardTranslator.t("ui.deleteCard")}
        description={flashcardTranslator.t(
          "ui.thisCardAndItsReviewHistoryWillBePermanentlyDeleted"
        )}
        danger
        confirmText={flashcardTranslator.t("ui.delete")}
        onCancel={() => setDeletingCard(null)}
        onConfirm={() => void confirmDeleteCard()}
      />
      <MobileConfirmDialog
        open={deletingDeck}
        title={flashcardTranslator.t("ui.deleteDeck")}
        description={
          childDecks.length > 0
            ? `${flashcardTranslator.t("deck.deleteWarning", {
                name: deck?.name ?? flashcardTranslator.t("ui.thisDeck"),
              })} ${flashcardTranslator.t("deck.deleteChildPromote", { count: childDecks.length })}`
            : flashcardTranslator.t("deck.deleteWarning", {
                name: deck?.name ?? flashcardTranslator.t("ui.thisDeck"),
              })
        }
        danger
        confirmText={flashcardTranslator.t("ui.delete")}
        onCancel={() => setDeletingDeck(false)}
        onConfirm={() => void confirmDeleteDeck()}
      />
    </div>
  );
}
