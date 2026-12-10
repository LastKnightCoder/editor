import { resolveActiveClozeGroup } from "@tau/shared/flashcard-cloze";
// 复习页（overlay·全屏沉浸）：3D 翻面纸卡 + 堆叠余量 + 滑动/按钮四档评分。
// 返回手势先经 useBackHandler 弹退出确认（已答部分已实时落库，退出只放弃未答部分）；
// 复习期间屏幕常亮。队列拉取后持快照，评分逐张实时落库（中途退出不丢进度）。

import {
  flashcardTranslator,
  flashcardCount,
  flashcardDisplayContext,
  useFlashcardI18n,
} from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMobileContentKit } from "../../services/editorKit";
import type { Descendant } from "slate";
import { Editor } from "@tau/editor";
import { Flame, MoreHorizontal, Paperclip, Shuffle, Square, Undo2, Volume2 } from "lucide-react";
import type { FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  cardSuspensionPatch,
  extractCardSrs,
  isCardLeech,
  isCardBuried,
  MINUTE_MS,
  orderReviewSessionCards,
  resolveDeckSchedule,
  studyDayBounds,
} from "@tau/shared/flashcard-schedule";
import {
  readClozeModePreference,
  readFuzzyClozePreference,
  writeClozeModePreference,
  writeFuzzyClozePreference,
  type ClozeReviewMode,
} from "@tau/shared/flashcard-cloze";
import {
  computeShuffledOptionIds,
  hasOptionLetterReference,
  readShuffleOptionsPreference,
  resolveDisplayOptions,
  writeShuffleOptionsPreference,
} from "@tau/shared/flashcard-options";
import { ActionSheet, type ActionSheetItem } from "../../components/ActionSheet";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { SnapSheet } from "../../components/SnapSheet";
import { toast } from "../../components/toast";
import { useBackHandler } from "../../router";
import { useOptionalPageInstanceContext } from "../../router/pageLifecycle";
import { useKeepScreenAwake } from "../../hooks/useKeepScreenAwake";
import { useEdgeFade } from "../../hooks/useScrollState";
import * as tauri from "../../services/tauri";
import { ReferenceEntry, ReviewCardBack, ReviewCardFront } from "./ReviewCard";
import { canSubmitAnswer, checkAnswer, extractBlanks, type ReviewAnswer } from "./reviewFlow";
import { useMobileFlashcardTts } from "./useMobileFlashcardTts";
import { richTextPlainText } from "../../utils/richTextText";
import { REVIEW_RATINGS, formatDurationSpan, nextIntervalPreview } from "./constants";
import {
  invalidateFlashcardDeckStats,
  invalidateFlashcardQueries,
  fetchPlannedReviewBatch,
  useFlashcardDecks,
  useFlashcardSchedule,
} from "./queries";
import { clearCustomReviewSession, getCustomReviewSession } from "./customStudyStore";
import { RescheduleSheet } from "./RescheduleSheet";
import type {
  Flashcard,
  FlashcardOption,
  FlashcardReviewRating,
  FlashcardUndoReviewPayload,
} from "./types";
import { useAnswerJudgement } from "./useAnswerJudgement";

const SWIPE_COMMIT_PX = 96;
const REVIEW_BATCH_SIZE = 20;

type SessionStats = {
  ratings: Array<{ rating: FlashcardReviewRating; correct: boolean }>;
  startedAt: number;
};

type UndoHistoryEntry = {
  prevQueue: Flashcard[];
  prevIndex: number;
  prevRelearnCounts: Record<number, number>;
  rating: FlashcardReviewRating;
  receipt: FlashcardUndoReviewPayload | null;
};

type FlashcardReviewPageProps = {
  /** -1 表示全库队列，-2 表示自定义学习队列 */
  deckId: number;
  /** 今日临时追加的新卡配额 */
  extraNew?: number;
  /** 自定义学习会话 ID（来自 customStudyStore） */
  sessionId?: string;
  includeSubdecks?: boolean;
  onRequestClose: () => void;
  onEditCard?: (card: Flashcard) => void;
  onOpenSourceAnchor?: (anchor: FlashcardSourceAnchor) => void;
  onError: (error: unknown, fallback: string) => void;
};

function extractMobileFrontSpeech(card: Flashcard): string {
  if (card.type === "cloze") {
    const activeGroup = resolveActiveClozeGroup(card.prompt, card.data.clozeGroup);
    const walk = (nodes: unknown[]): string =>
      nodes
        .map(raw => {
          if (!raw || typeof raw !== "object") return "";
          const node = raw as Record<string, unknown>;
          if (node.type === "flashcard-blank") {
            const g = typeof node.group === "number" ? node.group : 1;
            const isActive = activeGroup == null || g === activeGroup;
            return isActive ? "，" : String(node.answer ?? "");
          }
          if (typeof node.text === "string") return node.text;
          if (Array.isArray(node.children)) return walk(node.children);
          return "";
        })
        .join("");
    return walk(card.prompt).replace(/\s+/g, " ").trim();
  }
  return richTextPlainText(card.prompt).replace(/\s+/g, " ").trim();
}

function extractMobileBackSpeech(card: Flashcard): string {
  if (card.type === "qa") {
    const rich = Array.isArray(card.data.answerRich) ? richTextPlainText(card.data.answerRich) : "";
    return (rich || card.data.answer || "").replace(/\s+/g, " ").trim();
  }
  if (card.type === "cloze") {
    return extractBlanks(card.prompt, card.data.clozeGroup)
      .map(b => b.answer)
      .join("；");
  }
  if (card.type === "boolean") {
    return (card.data.booleanAnswer ?? true)
      ? flashcardTranslator.t("ui.true")
      : flashcardTranslator.t("ui.false");
  }
  return (card.data.options ?? [])
    .filter(o => o.isCorrect)
    .map(o => o.label)
    .join("；");
}

export function FlashcardReviewPage({
  deckId,
  extraNew = 0,
  sessionId,
  includeSubdecks = true,
  onRequestClose,
  onEditCard,
  onOpenSourceAnchor,
  onError,
}: FlashcardReviewPageProps) {
  useFlashcardI18n();
  const customConfig = useMemo(
    () => (sessionId ? getCustomReviewSession(sessionId) : null),
    [sessionId]
  );
  const practiceOnly = Boolean(customConfig?.practiceOnly);
  const contentKit = useMobileContentKit("read");
  useKeepScreenAwake(true);
  const pageCtx = useOptionalPageInstanceContext();
  const decksQuery = useFlashcardDecks();
  const scheduleQuery = useFlashcardSchedule();

  const [queue, setQueue] = useState<Flashcard[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [answer, setAnswer] = useState<ReviewAnswer>({});
  const [isCorrect, setIsCorrect] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [stats, setStats] = useState<SessionStats | null>(null);
  const [history, setHistory] = useState<UndoHistoryEntry[]>([]);
  const [relearnCounts, setRelearnCounts] = useState<Record<number, number>>({});
  const [confirmExit, setConfirmExit] = useState(false);
  const [cardMenuOpen, setCardMenuOpen] = useState(false);
  const [rescheduleCardId, setRescheduleCardId] = useState<number | null>(null);
  const [referenceCard, setReferenceCard] = useState<Flashcard | null>(null);
  const [shuffleOptions, setShuffleOptions] = useState(() => readShuffleOptionsPreference());
  const [clozeMode, setClozeModeState] = useState<ClozeReviewMode>(() =>
    readClozeModePreference("reveal")
  );
  const [fuzzyCloze, setFuzzyClozeState] = useState<boolean>(() => readFuzzyClozePreference());
  const [tappedBlanks, setTappedBlanks] = useState<Record<string, boolean>>({});
  const [cardTurn, setCardTurn] = useState(0);
  const shuffleCacheRef = useRef<{ key: string; ids: string[] } | null>(null);
  const editingCardIdRef = useRef<number | null>(null);
  const indexRef = useRef(index);
  indexRef.current = index;
  const judgement = useAnswerJudgement();
  const { reset: resetJudgement, judge: judgeAnswer, isConfigured: canJudge } = judgement;
  const revealedRef = useRef(false);
  const submittingRef = useRef(false);
  const loadedScopeRef = useRef<string | null>(null);
  const queueRequestRef = useRef(0);
  const latestCardsRef = useRef(new Map<number, Flashcard | null>());
  const rescheduledIdsRef = useRef(new Set<number>());
  const globalSchedule = scheduleQuery.data ?? DEFAULT_FLASHCARD_SCHEDULE;

  const decksById = useMemo(
    () => new Map((decksQuery.data ?? []).map(deck => [deck.id, deck])),
    [decksQuery.data]
  );
  // 滑动跟手位移（仅揭示态生效；ref 同步记录，touchend 时读最新值）
  const [swipeDx, setSwipeDx] = useState(0);
  const swipeDxRef = useRef(0);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  // 卡片正/背面内容滚动区：贴边内容渐隐（内容超长时上下边缘不硬切）
  const frontScrollRef = useRef<HTMLDivElement>(null);
  const backScrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(frontScrollRef);
  useEdgeFade(backScrollRef);

  const ratingCounts = useMemo(() => {
    const result = { easy: 0, normal: 0, struggle: 0, hard: 0 } as Record<
      FlashcardReviewRating,
      number
    >;
    for (const item of stats?.ratings ?? []) result[item.rating] += 1;
    return result;
  }, [stats]);

  const resetForCard = useCallback(() => {
    revealedRef.current = false;
    resetJudgement();
    setFlipped(false);
    setAnswer({});
    setIsCorrect(null);
    setTappedBlanks({});
    setSwipeDx(0);
    setCardTurn(prev => prev + 1);
  }, [resetJudgement]);

  const fetchPlannedBatch = useCallback(
    async (batchLimit = REVIEW_BATCH_SIZE): Promise<Flashcard[]> => {
      if (customConfig) {
        if (customConfig.cardIds.length === 0) return [];
        const byId = new Map(
          (await tauri.flashcardGetCards(customConfig.cardIds)).map(card => [card.id, card])
        );
        return customConfig.cardIds
          .map(id => byId.get(id))
          .filter((card): card is Flashcard => !!card && card.status !== "suspended");
      }
      return fetchPlannedReviewBatch(deckId, extraNew, batchLimit, includeSubdecks);
    },
    [deckId, extraNew, customConfig, includeSubdecks]
  );

  const loadQueue = useCallback(() => {
    const request = ++queueRequestRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setQueue(null);
    setLoadFailed(false);
    void fetchPlannedBatch(REVIEW_BATCH_SIZE)
      .then(cards => {
        if (request !== queueRequestRef.current) return;
        latestCardsRef.current = new Map(cards.map(card => [card.id, card]));
        rescheduledIdsRef.current.clear();
        setQueue(cards);
        setIndex(0);
        setHistory([]);
        setRelearnCounts({});
        resetForCard();
        setStats(cards.length > 0 ? { ratings: [], startedAt: Date.now() } : null);
      })
      .catch(error => {
        if (request !== queueRequestRef.current) return;
        setLoadFailed(true);
        onError(error, flashcardTranslator.t("ui.couldNotLoadReviewQueue"));
      })
      .finally(() => {
        if (request !== queueRequestRef.current) return;
        submittingRef.current = false;
        setSubmitting(false);
      });
  }, [fetchPlannedBatch, resetForCard, onError]);

  useEffect(() => {
    const scope = `${deckId}:${extraNew}:${sessionId ?? ""}:${includeSubdecks}`;
    if (loadedScopeRef.current === scope) return;
    loadedScopeRef.current = scope;
    loadQueue();
  }, [loadQueue, deckId, extraNew, sessionId, includeSubdecks]);

  // 从编辑页返回复习页时，原地刷新被编辑的那张卡（删掉/暂停则顺移）
  useEffect(() => {
    const next = pageCtx?.phase;
    if (next === "active" && editingCardIdRef.current !== null) {
      const targetId = editingCardIdRef.current;
      editingCardIdRef.current = null;
      submittingRef.current = true;
      setSubmitting(true);
      void tauri
        .flashcardGetCard(targetId)
        .then(updated => {
          latestCardsRef.current.set(targetId, updated);
          setQueue(prevQueue => {
            if (!prevQueue) return prevQueue;
            if (!updated || updated.status === "suspended") {
              return prevQueue.filter((item, at) => at < indexRef.current || item.id !== targetId);
            }
            return prevQueue.map((item, at) =>
              at >= indexRef.current && item.id === targetId ? updated : item
            );
          });
          resetForCard();
        })
        .catch(error => onError(error, flashcardTranslator.t("ui.couldNotLoadReviewQueue")))
        .finally(() => {
          submittingRef.current = false;
          setSubmitting(false);
        });
    }
  }, [pageCtx?.phase, resetForCard, onError]);

  const current = queue?.[index];
  const currentSchedule = useMemo(
    () =>
      current
        ? resolveDeckSchedule(globalSchedule, decksById.get(current.deckId)?.meta)
        : globalSchedule,
    [current, globalSchedule, decksById]
  );
  const tts = useMobileFlashcardTts();
  const toggleSpeak = useCallback(() => {
    if (!current) return;
    if (tts.speaking || tts.loading) {
      tts.stop();
      return;
    }
    const text = flipped
      ? extractMobileBackSpeech(current) || extractMobileFrontSpeech(current)
      : extractMobileFrontSpeech(current);
    if (text) tts.speak(text, currentSchedule.ttsRate);
  }, [current, flipped, tts, currentSchedule.ttsRate]);

  useEffect(() => {
    tts.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 换卡时停止上一张朗读
  }, [current?.id]);

  const lastAutoSpokenRef = useRef("");
  useEffect(() => {
    if (!current || !tts.supported) return;
    const phaseKey = `${current.id}:${flipped ? "back" : "front"}`;
    if (lastAutoSpokenRef.current === phaseKey) return;
    if (!flipped && currentSchedule.ttsAutoPlayFront) {
      const text = extractMobileFrontSpeech(current);
      if (text) {
        lastAutoSpokenRef.current = phaseKey;
        tts.speak(text, currentSchedule.ttsRate);
      }
    } else if (flipped && currentSchedule.ttsAutoPlayBack) {
      const text = extractMobileBackSpeech(current);
      if (text) {
        lastAutoSpokenRef.current = phaseKey;
        tts.speak(text, currentSchedule.ttsRate);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    current?.id,
    flipped,
    tts.supported,
    currentSchedule.ttsAutoPlayFront,
    currentSchedule.ttsAutoPlayBack,
    currentSchedule.ttsRate,
  ]);
  const displayOptions = useMemo<FlashcardOption[]>(() => {
    if (!current || (current.type !== "single-choice" && current.type !== "multiple-choice"))
      return [];
    const raw = current.data.options ?? [];
    if (!shuffleOptions || hasOptionLetterReference(raw)) return raw;
    const key = `${current.id}:${cardTurn}`;
    if (shuffleCacheRef.current?.key !== key) {
      shuffleCacheRef.current = { key, ids: computeShuffledOptionIds(raw) };
    }
    return resolveDisplayOptions(raw, shuffleCacheRef.current.ids);
  }, [current, cardTurn, shuffleOptions]);
  const toggleShuffleOptions = useCallback(() => {
    setShuffleOptions(prev => {
      const next = !prev;
      writeShuffleOptionsPreference(next);
      return next;
    });
  }, []);
  const toggleClozeMode = useCallback(() => {
    setClozeModeState(prev => {
      const next: ClozeReviewMode = prev === "reveal" ? "type" : "reveal";
      writeClozeModePreference(next);
      return next;
    });
    setTappedBlanks({});
  }, []);
  const toggleFuzzyCloze = useCallback(() => {
    setFuzzyClozeState(prev => {
      const next = !prev;
      writeFuzzyClozePreference(next);
      return next;
    });
  }, []);
  const toggleTapBlank = useCallback((blankId: string) => {
    setTappedBlanks(prev => ({ ...prev, [blankId]: !prev[blankId] }));
  }, []);
  const effectiveCorrect =
    current?.type === "qa" ? (judgement.result ? judgement.result.score >= 6 : null) : isCorrect;
  const total = queue?.length ?? 0;
  const finished = queue !== null && index >= total;
  // 续批：一批复完检查是否仍有受今日限额保护的到期卡
  const [hasMoreDue, setHasMoreDue] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!finished) return;
    if (customConfig) {
      setHasMoreDue(false);
      return;
    }
    let cancelled = false;
    fetchPlannedBatch(1)
      .then(cards => {
        if (!cancelled) setHasMoreDue(cards.length > 0);
      })
      .catch(() => {
        // 探测失败时保守地保留「再来一轮」入口：点开后 startNextRound 会拉真实队列修正
        if (!cancelled) setHasMoreDue(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  const startNextRound = async () => {
    if (submittingRef.current) return;
    const request = ++queueRequestRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setLoadingMore(true);
    try {
      const cards = await fetchPlannedBatch(REVIEW_BATCH_SIZE);
      if (request !== queueRequestRef.current) return;
      if (cards.length === 0) {
        setHasMoreDue(false);
        return;
      }
      for (const card of cards) {
        latestCardsRef.current.set(card.id, card);
        rescheduledIdsRef.current.delete(card.id);
      }
      setQueue(cards);
      setIndex(0);
      setRelearnCounts({});
      resetForCard();
      setStats(prev => prev ?? { ratings: [], startedAt: Date.now() });
      setHasMoreDue(false);
    } catch (error) {
      if (request === queueRequestRef.current)
        onError(error, flashcardTranslator.t("ui.couldNotLoadReviewQueue"));
    } finally {
      if (request === queueRequestRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
        setLoadingMore(false);
      }
    }
  };

  /** 退出复习：卡片列表/统计在整个会话中被刻意不刷新，这里统一补一次全量失效 */
  const closeReview = () => {
    queueRequestRef.current += 1;
    if (sessionId) clearCustomReviewSession(sessionId);
    if (!practiceOnly) invalidateFlashcardQueries();
    onRequestClose();
  };

  // 返回手势：可安全退出时补一次列表失效后放行弹栈（handler 内严禁调 goBack——
  // 外层 historyBack 的并发守卫会拒绝嵌套调用，手势会无声失败）；
  // 已开始复习则先确认，确认后的退出走 closeReview → goBackBypassed
  useBackHandler(() => {
    if (finished || (stats?.ratings.length ?? 0) === 0) {
      queueRequestRef.current += 1;
      if (sessionId) clearCustomReviewSession(sessionId);
      invalidateFlashcardQueries();
      return false;
    }
    setConfirmExit(true);
    return true;
  });

  // 提交中的同步锁：submitting 是异步 state，评分按钮连点时第二次点击仍会读到
  // false，导致同一张卡提交两次、index 跳两张的"跳题"缺陷
  const submitRating = useCallback(
    async (rating: FlashcardReviewRating) => {
      if (!current || !queue || submittingRef.current) return;
      const prevQueue = queue;
      const prevIndex = index;
      const prevRelearnCounts = relearnCounts;

      if (practiceOnly) {
        setHistory(prev => [
          ...prev,
          { prevQueue, prevIndex, prevRelearnCounts, rating, receipt: null },
        ]);
        setStats(prev =>
          prev
            ? {
                ...prev,
                ratings: [
                  ...prev.ratings,
                  {
                    rating,
                    correct: effectiveCorrect ?? (rating === "easy" || rating === "normal"),
                  },
                ],
              }
            : prev
        );
        if (rating === "hard" || rating === "struggle") {
          const rest = prevQueue.slice(prevIndex + 1);
          const insertAt = Math.min(rest.length, rating === "hard" ? 2 : 4);
          setQueue([
            ...prevQueue.slice(0, prevIndex + 1),
            ...rest.slice(0, insertAt),
            current,
            ...rest.slice(insertAt),
          ]);
          setRelearnCounts(prev => ({ ...prev, [current.id]: (prev[current.id] ?? 0) + 1 }));
        }
        resetForCard();
        setIndex(prevIndex + 1);
        return;
      }

      submittingRef.current = true;
      setSubmitting(true);
      const nowMs = Date.now();
      try {
        const result = await tauri.flashcardSubmitReview(current.id, current.deckId, rating);
        latestCardsRef.current.set(current.id, result);
        // 只刷卡组统计与今日用量：全量失效会让底层挂载页每评一张重拉一次全量列表
        invalidateFlashcardDeckStats();
        setHistory(prev => [
          ...prev,
          { prevQueue, prevIndex, prevRelearnCounts, rating, receipt: result.undo },
        ]);
        setStats(prev =>
          prev
            ? {
                ...prev,
                ratings: [
                  ...prev.ratings,
                  {
                    rating,
                    correct: effectiveCorrect ?? (rating === "easy" || rating === "normal"),
                  },
                ],
              }
            : prev
        );

        const buriedSet =
          result.buriedSiblingIds && result.buriedSiblingIds.length > 0
            ? new Set(result.buriedSiblingIds)
            : null;
        if (buriedSet) {
          const until = studyDayBounds(nowMs, currentSchedule.dayCutoffHour).nextStartMs;
          for (const sibId of buriedSet) {
            const existingSib = latestCardsRef.current.get(sibId);
            if (existingSib) {
              latestCardsRef.current.set(sibId, {
                ...existingSib,
                data: {
                  ...existingSib.data,
                  srs: { ...extractCardSrs(existingSib.data), buriedUntil: until },
                },
              });
            }
          }
        }
        const rawRemaining = prevQueue.slice(prevIndex + 1);
        const filteredRemaining = buriedSet
          ? rawRemaining.filter(item => !buriedSet.has(item.id))
          : rawRemaining;
        const buriedInQueueCount = rawRemaining.length - filteredRemaining.length;

        if (result.leechTriggered) {
          const lapses = extractCardSrs(result.data).lapses;
          toast({
            type: "warning",
            text: flashcardTranslator.t(
              result.leechAutoSuspended ? "leech.autoSuspended" : "leech.triggered",
              { lapses }
            ),
            duration: 4500,
          });
        } else if (buriedInQueueCount > 0) {
          toast({
            type: "info",
            text: flashcardTranslator.t("review.buriedSiblingsToast", {
              count: buriedInQueueCount,
            }),
          });
        }

        const learnAheadMs = currentSchedule.learnAheadMinutes * MINUTE_MS;
        const shouldRequeue =
          !result.leechAutoSuspended &&
          result.isInSessionStep &&
          result.dueTime <= Date.now() + learnAheadMs;
        if (shouldRequeue) {
          const updatedCard: Flashcard = {
            ...current,
            ...result,
            references: result.references?.length ? result.references : current.references,
          };
          const pending = [...filteredRemaining, updatedCard];
          setQueue([
            ...prevQueue.slice(0, prevIndex + 1),
            ...orderReviewSessionCards(pending, Date.now()),
          ]);
          setRelearnCounts(prev => ({ ...prev, [current.id]: (prev[current.id] ?? 0) + 1 }));
          const spanMs = Math.max(MINUTE_MS, result.dueTime - nowMs);
          toast({
            type: "info",
            text: flashcardTranslator.t("review.requeuedStep", {
              span: formatDurationSpan(spanMs, flashcardDisplayContext()),
            }),
          });
        } else if (buriedInQueueCount > 0) {
          setQueue([...prevQueue.slice(0, prevIndex + 1), ...filteredRemaining]);
        }

        resetForCard();
        setIndex(prevIndex + 1);
      } catch (error) {
        onError(error, flashcardTranslator.t("ui.couldNotSubmitReviewResult"));
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [
      current,
      queue,
      index,
      relearnCounts,
      currentSchedule,
      effectiveCorrect,
      practiceOnly,
      resetForCard,
      onError,
    ]
  );

  const handleUndo = useCallback(async () => {
    const last = history[history.length - 1];
    if (!last || submittingRef.current) {
      if (!last) toast({ type: "info", text: flashcardTranslator.t("ui.thereIsNoRatingToUndo") });
      return;
    }
    if (!last.receipt) {
      setHistory(prev => prev.slice(0, -1));
      setStats(prev => (prev ? { ...prev, ratings: prev.ratings.slice(0, -1) } : prev));
      setQueue(last.prevQueue);
      setIndex(last.prevIndex);
      setRelearnCounts(last.prevRelearnCounts);
      resetForCard();
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const restored = await tauri.flashcardUndoReview(last.receipt);
      latestCardsRef.current.set(restored.id, restored);
      if (last.receipt.buriedSiblings?.length) {
        const siblings = await tauri.flashcardGetCards(
          last.receipt.buriedSiblings.map(item => item.cardId)
        );
        for (const sibling of siblings) latestCardsRef.current.set(sibling.id, sibling);
      }
      invalidateFlashcardDeckStats();
      setHistory(prev => prev.slice(0, -1));
      setStats(prev => (prev ? { ...prev, ratings: prev.ratings.slice(0, -1) } : prev));
      const pending = last.prevQueue
        .slice(last.prevIndex)
        .map(card =>
          latestCardsRef.current.has(card.id) ? latestCardsRef.current.get(card.id) : card
        )
        .filter(
          (card): card is Flashcard =>
            !!card &&
            card.status !== "suspended" &&
            !isCardBuried(card, Date.now()) &&
            !rescheduledIdsRef.current.has(card.id)
        );
      setQueue([...last.prevQueue.slice(0, last.prevIndex), ...pending]);
      setIndex(last.prevIndex);
      setRelearnCounts(last.prevRelearnCounts);
      resetForCard();
      const ratingMeta = REVIEW_RATINGS.find(item => item.value === last.rating);
      toast({
        type: "info",
        text: flashcardTranslator.t("review.undoRating", {
          rating: ratingMeta ? flashcardTranslator.t(ratingMeta.message) : last.rating,
        }),
      });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotUndo"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [history, resetForCard, onError]);

  const handleBuryCurrent = useCallback(async () => {
    if (!current || !queue || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    const buriedCard = current;
    const at = index;
    const until = studyDayBounds(Date.now(), currentSchedule.dayCutoffHour).nextStartMs;
    try {
      const res = await tauri.flashcardBuryCard(buriedCard.id, until);
      latestCardsRef.current.set(buriedCard.id, res.card);
      invalidateFlashcardDeckStats();
      setQueue(prev => (prev ? prev.filter((_, i) => i !== at) : prev));
      resetForCard();
      toast({
        type: "info",
        text: flashcardTranslator.t("bury.cardSuccess"),
        duration: 4500,
        action: {
          label: flashcardTranslator.t("ui.undo"),
          onClick: () => {
            if (submittingRef.current) return;
            submittingRef.current = true;
            setSubmitting(true);
            void tauri
              .flashcardBuryCard(buriedCard.id, res.previousBuriedUntil)
              .then(restored => {
                latestCardsRef.current.set(restored.card.id, restored.card);
                invalidateFlashcardDeckStats();
                setQueue(prev => {
                  const pos = indexRef.current;
                  return [
                    ...(prev ?? []).slice(0, pos),
                    restored.card,
                    ...(prev ?? []).slice(pos).filter(card => card.id !== restored.card.id),
                  ];
                });
                resetForCard();
              })
              .catch(error => onError(error, flashcardTranslator.t("ui.couldNotUndo")))
              .finally(() => {
                submittingRef.current = false;
                setSubmitting(false);
              });
          },
        },
      });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotUpdateCardStatus"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [current, queue, index, currentSchedule.dayCutoffHour, resetForCard, onError]);

  const handleSuspendCurrent = useCallback(async () => {
    if (!current || !queue || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    const suspendedCard = current;
    const at = index;
    try {
      const pausedCard = await tauri.flashcardUpdateCard(
        suspendedCard.id,
        cardSuspensionPatch(suspendedCard, true)
      );
      latestCardsRef.current.set(suspendedCard.id, pausedCard);
      invalidateFlashcardDeckStats();
      setQueue(prev => (prev ? prev.filter((_, i) => i !== at) : prev));
      resetForCard();
      toast({
        type: "info",
        text: flashcardTranslator.t("ui.cardSuspended"),
        duration: 4500,
        action: {
          label: flashcardTranslator.t("ui.undo"),
          onClick: () => {
            if (submittingRef.current) return;
            submittingRef.current = true;
            setSubmitting(true);
            void tauri
              .flashcardUpdateCard(suspendedCard.id, cardSuspensionPatch(pausedCard, false))
              .then(restored => {
                latestCardsRef.current.set(restored.id, restored);
                invalidateFlashcardDeckStats();
                setQueue(prev => {
                  const at = indexRef.current;
                  return [
                    ...(prev ?? []).slice(0, at),
                    restored,
                    ...(prev ?? []).slice(at).filter(card => card.id !== restored.id),
                  ];
                });
                resetForCard();
              })
              .catch(error => onError(error, flashcardTranslator.t("ui.couldNotUpdateCardStatus")))
              .finally(() => {
                submittingRef.current = false;
                setSubmitting(false);
              });
          },
        },
      });
    } catch (error) {
      onError(error, flashcardTranslator.t("ui.couldNotUpdateCardStatus"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [current, queue, index, resetForCard, onError]);

  const handleSkipCurrent = useCallback(() => {
    if (!current || !queue || submittingRef.current) return;
    setQueue(prev => {
      if (!prev) return prev;
      const next = prev.filter((_, i) => i !== index);
      next.push(current);
      return next;
    });
    resetForCard();
  }, [current, queue, index, resetForCard]);

  /** 正面翻到背面：作答后自动判分；未作答（如 QA / 点击揭晓填空）视为自评 */
  const reveal = useCallback(() => {
    if (!current || flipped || revealedRef.current) return;
    revealedRef.current = true;
    setIsCorrect(checkAnswer(current, answer, { fuzzyCloze, clozeMode }));
    setFlipped(true);
    if (current.type === "qa" && answer.qa?.trim() && canJudge)
      void judgeAnswer(answer.qa, current);
  }, [current, flipped, answer, fuzzyCloze, clozeMode, canJudge, judgeAnswer]);

  // ── 卡片滑动手势（仅揭示态；热区为卡片本身，避开左缘返回区）──
  // 拖拽位移经 rAF 合帧写 state：touchmove 逐帧 setState 会连带整张背面子树重渲染
  const swipeFrameRef = useRef<number | null>(null);
  const onTouchStart = (event: React.TouchEvent) => {
    if (!flipped) return;
    touchStartX.current = event.touches[0].clientX;
    touchStartY.current = event.touches[0].clientY;
    swipeDxRef.current = 0;
  };
  const onTouchMove = (event: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    swipeDxRef.current = event.touches[0].clientX - touchStartX.current;
    if (swipeFrameRef.current !== null) return;
    swipeFrameRef.current = requestAnimationFrame(() => {
      swipeFrameRef.current = null;
      setSwipeDx(swipeDxRef.current);
    });
  };
  const onTouchEnd = (event: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const dx = swipeDxRef.current;
    const dy = event.changedTouches[0].clientY - (touchStartY.current ?? 0);
    touchStartX.current = null;
    touchStartY.current = null;
    swipeDxRef.current = 0;
    setSwipeDx(0);
    if (!flipped || submitting) return;
    // 横向位移须达阈值且为主导方向：背面内容纵向滚动时斜向位移不触发评分
    if (Math.abs(dx) < SWIPE_COMMIT_PX || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    if (dx > 0) void submitRating("normal");
    else void submitRating("hard");
  };
  useEffect(
    () => () => {
      if (swipeFrameRef.current !== null) cancelAnimationFrame(swipeFrameRef.current);
    },
    []
  );

  // ── 渲染 ──
  if (queue === null && loadFailed) {
    return (
      <div className="bg-page fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 px-10">
        <div className="text-[40px]">🌧️</div>
        <div className="text-ink-1 text-[17px] font-extrabold">
          {flashcardTranslator.t("ui.couldNotLoadReviewQueue2")}
        </div>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => {
              setLoadFailed(false);
              loadQueue();
            }}
            className="shadow-lift text-ink-inverse rounded-[16px] px-7 py-3 text-[14.5px] font-extrabold"
            style={{ background: "var(--tau-accent)" }}
          >
            {flashcardTranslator.t("ui.retry")}
          </button>
          <button
            type="button"
            onClick={closeReview}
            className="text-ink-2 active:bg-hover rounded-[16px] px-7 py-3 text-[14.5px] font-extrabold"
          >
            {flashcardTranslator.t("ui.leaveForNow")}
          </button>
        </div>
      </div>
    );
  }

  if (queue === null) {
    return (
      <div className="bg-page fixed inset-0 z-50 grid place-items-center">
        <div className="text-ink-2 text-[13.5px] font-bold">
          {flashcardTranslator.t("ui.preparingCards")}
        </div>
      </div>
    );
  }

  if (total === 0) {
    return (
      <div className="bg-page fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 px-10">
        <div className="bg-tag-1-soft grid h-28 w-28 place-items-center rounded-[28px] text-[44px]">
          🗂️
        </div>
        <div className="text-center">
          <div className="text-ink-1 text-[18px] font-extrabold">
            {flashcardTranslator.t("ui.noCardsAreDueNow")}
          </div>
          <div className="text-ink-2 mt-2 text-[13px] font-semibold">
            {flashcardTranslator.t("ui.cardsWillAppearHereWhenTheyAreDue")}
          </div>
        </div>
        <button
          type="button"
          onClick={closeReview}
          className="shadow-lift text-ink-inverse rounded-[16px] px-8 py-3 text-[14.5px] font-extrabold"
          style={{ background: "var(--tau-accent)" }}
        >
          {flashcardTranslator.t("ui.ok")}
        </button>
      </div>
    );
  }

  if (finished) {
    const count = stats?.ratings.length ?? 0;
    const correctCount = stats?.ratings.filter(item => item.correct).length ?? 0;
    const minutes = Math.max(
      1,
      Math.round((Date.now() - (stats?.startedAt ?? Date.now())) / 60000)
    );
    return (
      <div className="bg-page fixed inset-0 z-50 flex flex-col items-center justify-center px-7">
        <div className="bg-tag-1-soft grid h-[132px] w-[132px] place-items-center rounded-full text-[46px]">
          🎉
        </div>
        <div className="text-ink-1 mt-5 text-[21px] font-extrabold">
          {hasMoreDue || loadingMore
            ? flashcardTranslator.t("ui.batchCompleted")
            : flashcardTranslator.t("ui.reviewCompleted")}
        </div>
        <div className="text-ink-2 mt-2 text-[13px] font-semibold">
          {flashcardCount("review.mobileSummary", count, {
            reviewed: count,
            minutes,
            percent: count > 0 ? Math.round((correctCount / count) * 100) : 0,
          })}
        </div>
        <div className="mt-7 grid w-full grid-cols-4 gap-2.5">
          {REVIEW_RATINGS.map(item => (
            <div key={item.value} className="bg-surface shadow-card rounded-[18px] p-3 text-center">
              <b className="block text-[19px] font-extrabold" style={{ color: item.color }}>
                {ratingCounts[item.value]}
              </b>
              <span className="text-ink-2 mt-0.5 block text-[11px] font-bold">
                {flashcardTranslator.t(item.message)}
              </span>
            </div>
          ))}
        </div>
        {hasMoreDue ? (
          <button
            type="button"
            disabled={loadingMore}
            onClick={startNextRound}
            className="shadow-lift text-ink-inverse mt-8 w-full rounded-[17px] py-[15px] text-[15px] font-extrabold disabled:opacity-60"
            style={{ background: "var(--tau-accent)" }}
          >
            {loadingMore
              ? flashcardTranslator.t("ui.preparing")
              : flashcardTranslator.t("ui.moreCardsAreDueReviewAnotherBatch")}
          </button>
        ) : (
          <button
            type="button"
            onClick={closeReview}
            className="shadow-lift text-ink-inverse mt-8 w-full rounded-[17px] py-[15px] text-[15px] font-extrabold"
            style={{ background: "var(--tau-accent)" }}
          >
            {flashcardTranslator.t("ui.done")}
          </button>
        )}
        {hasMoreDue ? (
          <button
            type="button"
            onClick={closeReview}
            className="text-ink-3 mt-3 px-4 py-2 text-[13px] font-extrabold"
          >
            {flashcardTranslator.t("ui.stopHere")}
          </button>
        ) : null}
        {history.length > 0 ? (
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleUndo()}
            className="text-ink-2 mt-2 inline-flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-bold disabled:opacity-50"
          >
            <Undo2 size={13} />
            {flashcardTranslator.t("ui.undo")}
          </button>
        ) : null}
      </div>
    );
  }

  if (!current) return null;

  const cardMenuItems: ActionSheetItem[] = [
    ...(onEditCard
      ? [
          {
            label: flashcardTranslator.t("ui.editCard"),
            icon: "✎",
            onClick: () => {
              setCardMenuOpen(false);
              editingCardIdRef.current = current.id;
              resetForCard();
              onEditCard(current);
            },
          },
        ]
      : []),
    {
      label: flashcardTranslator.t("ui.buryCard"),
      icon: "⏳",
      onClick: () => {
        setCardMenuOpen(false);
        void handleBuryCurrent();
      },
    },
    {
      label: flashcardTranslator.t("ui.reschedule"),
      icon: "📅",
      onClick: () => {
        setCardMenuOpen(false);
        setRescheduleCardId(current.id);
      },
    },
    {
      label: flashcardTranslator.t("ui.skipForLater"),
      icon: "↷",
      onClick: () => {
        setCardMenuOpen(false);
        handleSkipCurrent();
      },
    },
    {
      label: flashcardTranslator.t("ui.suspendCard"),
      icon: "⏸",
      danger: true,
      onClick: () => {
        setCardMenuOpen(false);
        void handleSuspendCurrent();
      },
    },
  ];

  // 含当前张的直觉计数：做完第 1 张（index=1）时"还剩 9"= 当前第 2 张 + 后面 8 张
  const remaining = total - index;
  const deckColor = "var(--tau-accent)";

  return (
    <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
      {/* 顶栏：关闭 + 撤销 + 进度 + 模式/更多 */}
      <div className="flex-none px-5 pt-[calc(var(--mobile-safe-top)+10px)]">
        <div className="flex items-center justify-between gap-2 pb-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label={flashcardTranslator.t("ui.endReview")}
              onClick={() => {
                if ((stats?.ratings.length ?? 0) === 0) closeReview();
                else setConfirmExit(true);
              }}
              className="bg-surface text-ink-1 shadow-card grid h-8 w-8 place-items-center rounded-full text-[13px] active:scale-90"
            >
              ✕
            </button>
            <button
              type="button"
              aria-label={flashcardTranslator.t("ui.undo")}
              disabled={history.length === 0 || submitting}
              onClick={() => void handleUndo()}
              className="bg-surface text-ink-1 shadow-card grid h-8 w-8 place-items-center rounded-full active:scale-90 disabled:opacity-35"
            >
              <Undo2 size={14} />
            </button>
          </div>
          <span className="text-ink-2 flex min-w-0 items-center gap-1.5 truncate text-[12.5px] font-extrabold">
            <span className="truncate">
              {customConfig?.title
                ? customConfig.title
                : deckId === -1
                  ? flashcardTranslator.t("ui.allDecks")
                  : flashcardTranslator.t("ui.review2")}{" "}
              {flashcardTranslator.t("review.position", { current: index + 1, total })}
            </span>
            {practiceOnly ? (
              <span className="bg-accent-soft text-accent flex-none rounded-full px-2 py-0.5 text-[10px] font-extrabold">
                {flashcardTranslator.t("review.practiceBadge")}
              </span>
            ) : isCardLeech(current, currentSchedule.leechThreshold) ? (
              <span className="bg-danger-soft text-danger inline-flex flex-none items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-extrabold">
                <Flame size={10} />
                {flashcardTranslator.t("leech.badge", {
                  lapses: extractCardSrs(current.data).lapses,
                })}
              </span>
            ) : null}
          </span>
          <div className="flex items-center gap-1.5">
            {tts.supported ? (
              <button
                type="button"
                aria-label={flashcardTranslator.t("tts.speak")}
                aria-pressed={tts.speaking}
                onClick={toggleSpeak}
                className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition-colors active:scale-95 ${
                  tts.speaking || tts.loading
                    ? "bg-accent-soft text-accent-text"
                    : "bg-surface text-ink-2 shadow-card"
                }`}
              >
                {tts.speaking ? <Square size={10} fill="currentColor" /> : <Volume2 size={12} />}
                <span>
                  {tts.loading
                    ? flashcardTranslator.t("tts.loading")
                    : tts.speaking
                      ? flashcardTranslator.t("tts.stop")
                      : flashcardTranslator.t("tts.speak")}
                </span>
              </button>
            ) : null}
            {current.type === "cloze" ? (
              <>
                <button
                  type="button"
                  onClick={toggleClozeMode}
                  className="bg-surface text-ink-2 shadow-card inline-flex h-8 items-center rounded-full px-2.5 text-[11px] font-bold active:scale-95"
                >
                  {clozeMode === "reveal"
                    ? flashcardTranslator.t("ui.clozeModeReveal")
                    : flashcardTranslator.t("ui.clozeModeType")}
                </button>
                {clozeMode === "type" ? (
                  <button
                    type="button"
                    aria-pressed={fuzzyCloze}
                    onClick={toggleFuzzyCloze}
                    className={`inline-flex h-8 items-center rounded-full px-2 text-[11px] font-bold transition-colors active:scale-95 ${
                      fuzzyCloze
                        ? "bg-accent-soft text-accent-text"
                        : "bg-surface text-ink-3 shadow-card"
                    }`}
                  >
                    {flashcardTranslator.t("ui.clozeFuzzy")}
                  </button>
                ) : null}
              </>
            ) : current.type === "single-choice" || current.type === "multiple-choice" ? (
              <button
                type="button"
                aria-label={flashcardTranslator.t("ui.shuffleOptions")}
                aria-pressed={shuffleOptions}
                onClick={toggleShuffleOptions}
                className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-bold transition-colors active:scale-95 ${
                  shuffleOptions
                    ? "bg-accent-soft text-accent-text"
                    : "bg-surface text-ink-3 shadow-card"
                }`}
              >
                <Shuffle size={12} />
                <span>
                  {shuffleOptions
                    ? flashcardTranslator.t("ui.shuffleOptionsShort")
                    : flashcardTranslator.t("ui.originalOrderShort")}
                </span>
              </button>
            ) : null}
            <button
              type="button"
              aria-label={flashcardTranslator.t("ui.cardActions")}
              disabled={submitting}
              onClick={() => setCardMenuOpen(true)}
              className="bg-surface text-ink-1 shadow-card grid h-8 w-8 place-items-center rounded-full active:scale-90"
            >
              <MoreHorizontal size={15} />
            </button>
          </div>
        </div>
        <div className="bg-page h-1.5 overflow-hidden rounded-full">
          <div
            className="h-full rounded-full transition-[width] duration-500"
            style={{ width: `${((index + 1) / total) * 100}%`, background: "var(--tau-accent)" }}
          />
        </div>
        {/* 易忘卡（水蛭）非阻塞横幅：带编辑与搁置快捷操作 */}
        {isCardLeech(current, currentSchedule.leechThreshold) ? (
          <div className="bg-warn-soft/80 text-warn mt-2.5 flex items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-[11.5px] font-bold">
            <span className="flex min-w-0 items-center gap-1.5">
              <Flame size={13} className="flex-none" />
              <span className="truncate">
                {flashcardTranslator.t("leech.reviewBanner", {
                  lapses: extractCardSrs(current.data).lapses,
                })}
              </span>
            </span>
            <div className="flex flex-none items-center gap-1.5">
              {onEditCard ? (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    editingCardIdRef.current = current.id;
                    resetForCard();
                    onEditCard(current);
                  }}
                  className="bg-surface text-ink-1 rounded-full px-2.5 py-1 text-[11px] font-extrabold active:scale-95"
                >
                  {flashcardTranslator.t("leech.splitEdit")}
                </button>
              ) : null}
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleBuryCurrent()}
                className="bg-surface/75 text-warn rounded-full px-2.5 py-1 text-[11px] font-extrabold active:scale-95"
              >
                {flashcardTranslator.t("ui.bury")}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 3D 纸卡 + 堆叠余量 */}
      <div className="flex min-h-0 flex-1 flex-col justify-center px-6 py-4">
        <div className="relative h-full" style={{ perspective: "1300px" }}>
          {remaining >= 2 ? (
            <div className="bg-surface shadow-card absolute inset-0 translate-y-[14px] scale-[0.965] rounded-[26px] opacity-50" />
          ) : null}
          {remaining >= 1 ? (
            <div className="bg-surface shadow-card absolute inset-0 translate-y-[7px] scale-[0.982] rounded-[26px] opacity-75" />
          ) : null}
          <div
            className="absolute inset-0 cursor-pointer"
            style={{
              transformStyle: "preserve-3d",
              // 拖拽期间禁用过渡（跟手），松手回位/翻面才走弹性动画
              transition:
                swipeDx !== 0 ? "none" : "transform 0.65s cubic-bezier(0.34, 1.56, 0.5, 1)",
              transform: flipped ? `rotateY(180deg) translateX(${-swipeDx / 4}px)` : undefined,
              // 横向评分手势只声明 pan-y，不劫持背面的纵向滚动
              touchAction: "pan-y",
            }}
            onClick={event => {
              // 点到输入控件 / 按钮时不触发翻面：按钮承担各自语义（选项选择、
              // 挖空点显、翻面提交一律走各自交互），避免误翻面
              if (
                event.target instanceof Element &&
                event.target.closest("input, textarea, button, [data-cloze-input]")
              )
                return;
              if (flipped) return;
              reveal();
            }}
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
          >
            {/* 正面：色条/提示固定，中间内容区滚动（edge fade + 上下留白防贴边） */}
            <div
              className="bg-surface shadow-card absolute inset-0 flex flex-col rounded-[26px] p-5"
              style={{ backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden" }}
            >
              <div
                className="mb-2 h-1.5 w-full flex-none rounded-full"
                style={{ background: deckColor, opacity: 0.9 }}
              />
              <div
                ref={frontScrollRef}
                className="edge-fade-scroll -mt-1 min-h-0 flex-1 overflow-y-auto py-2"
              >
                <ReviewCardFront
                  card={current}
                  options={displayOptions}
                  answer={answer}
                  clozeMode={clozeMode}
                  fuzzyCloze={fuzzyCloze}
                  tappedBlanks={tappedBlanks}
                  onToggleTapBlank={toggleTapBlank}
                  relearnCount={relearnCounts[current.id]}
                  onAnswerChange={partial => setAnswer(prev => ({ ...prev, ...partial }))}
                />
              </div>
              <div className="text-ink-3 flex-none pt-2 text-center text-[11.5px] font-bold">
                {canSubmitAnswer(current, answer, { clozeMode })
                  ? flashcardTranslator.t("ui.useTheButtonBelowOrTapTheCardToReveal")
                  : flashcardTranslator.t("ui.tapTheCardToRevealTheAnswer")}
              </div>
            </div>
            {/* 背面：参考资料条钉在卡底，长内容滚动时始终可见 */}
            <div
              className="bg-surface shadow-card absolute inset-0 flex flex-col rounded-[26px] p-5"
              style={{
                backfaceVisibility: "hidden",
                WebkitBackfaceVisibility: "hidden",
                transform: "rotateY(180deg)",
              }}
            >
              <div
                className="mb-2 h-1.5 w-full flex-none rounded-full"
                style={{ background: deckColor, opacity: 0.9 }}
              />
              <div
                ref={backScrollRef}
                className="edge-fade-scroll min-h-0 flex-1 overflow-y-auto py-2"
              >
                <ReviewCardBack
                  card={current}
                  options={displayOptions}
                  answer={answer}
                  isCorrect={effectiveCorrect}
                  judgement={judgement}
                  clozeMode={clozeMode}
                  fuzzyCloze={fuzzyCloze}
                  onOpenSourceAnchor={onOpenSourceAnchor}
                />
              </div>
              {current.references[0] ? (
                <div className="flex-none pt-2.5">
                  <ReferenceEntry
                    title={current.references[0].title}
                    onOpen={() => setReferenceCard(current)}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* 底部：滑动提示 + 评分 */}
      <div className="flex-none px-6 pb-[calc(var(--mobile-safe-bottom)+18px)]">
        {flipped ? (
          <>
            <div className="flex items-center justify-between pb-2.5 text-[12px] font-extrabold">
              <span style={{ color: "var(--tau-tag-5)" }}>
                {flashcardTranslator.t("ui.swipeLeftForHard")}
              </span>
              <span className="text-ink-3">{flashcardTranslator.t("ui.swipeOnTheCard")}</span>
              <span style={{ color: "var(--tau-tag-2)" }}>
                {flashcardTranslator.t("ui.swipeRightForGood")}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2.5">
              {REVIEW_RATINGS.map(item => (
                <button
                  key={item.value}
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitRating(item.value)}
                  className="text-ink-inverse flex flex-col items-center gap-0.5 rounded-[17px] py-2.5 active:scale-95 disabled:opacity-60"
                  style={{ background: item.color }}
                >
                  <b className="text-[14px] font-extrabold">
                    {flashcardTranslator.t(item.message)}
                  </b>
                  <small className="text-[9.5px] font-bold opacity-85">
                    {practiceOnly
                      ? item.value === "hard" || item.value === "struggle"
                        ? flashcardTranslator.t("review.practiceRetry")
                        : flashcardTranslator.t("review.practiceDone")
                      : nextIntervalPreview(
                          current,
                          item.value,
                          flashcardDisplayContext(),
                          currentSchedule
                        )}
                  </small>
                </button>
              ))}
            </div>
          </>
        ) : (
          <button
            type="button"
            disabled={!canSubmitAnswer(current, answer, { clozeMode })}
            onClick={reveal}
            className="shadow-lift text-ink-inverse w-full rounded-[17px] py-[15px] text-[15px] font-extrabold transition-opacity disabled:opacity-40"
            style={{ background: "var(--tau-accent)" }}
          >
            {current.type === "qa" || current.type === "cloze"
              ? flashcardTranslator.t("ui.revealTheAnswer")
              : flashcardTranslator.t("ui.submitAndRevealAnswer")}
          </button>
        )}
      </div>

      <ActionSheet
        open={cardMenuOpen}
        title={flashcardTranslator.t("ui.cardActions")}
        items={cardMenuItems}
        onClose={() => setCardMenuOpen(false)}
      />

      {rescheduleCardId != null ? (
        <RescheduleSheet
          cardIds={[rescheduleCardId]}
          onClose={() => setRescheduleCardId(null)}
          onDone={cards => {
            for (const card of cards) {
              latestCardsRef.current.set(card.id, card);
              rescheduledIdsRef.current.add(card.id);
            }
            setQueue(prev =>
              prev
                ? prev.filter(
                    (card, at) => at < indexRef.current || !rescheduledIdsRef.current.has(card.id)
                  )
                : prev
            );
            resetForCard();
          }}
          onUndo={cards => {
            for (const card of cards) {
              latestCardsRef.current.set(card.id, card);
              rescheduledIdsRef.current.delete(card.id);
            }
            setQueue(prev => {
              if (!prev) return prev;
              const at = indexRef.current;
              const restored = cards.filter(
                card => card.status !== "suspended" && !isCardBuried(card, Date.now())
              );
              const ids = new Set(restored.map(card => card.id));
              return [
                ...prev.slice(0, at),
                ...restored,
                ...prev.slice(at).filter(card => !ids.has(card.id)),
              ];
            });
            resetForCard();
          }}
          onError={onError}
        />
      ) : null}

      <MobileConfirmDialog
        open={confirmExit}
        title={flashcardTranslator.t("ui.endReview")}
        description={flashcardCount("review.exitConfirm", stats?.ratings.length ?? 0)}
        confirmText={flashcardTranslator.t("ui.leave")}
        onCancel={() => setConfirmExit(false)}
        onConfirm={() => {
          // 先关弹窗再返回：等弹窗播完 200ms 退场，避免叠在页面退场转场上慢慢消失
          setConfirmExit(false);
          window.setTimeout(closeReview, 200);
        }}
      />
      {/* 参考资料预览：SnapSheet 支持上拉全屏（normal 0.78 / full），长内容阅读友好 */}
      <SnapSheet
        open={referenceCard !== null}
        defaultState="normal"
        states={["normal", "full"]}
        normalHeight={0.78}
        onClose={() => setReferenceCard(null)}
      >
        <SnapSheet.Handle />
        <header className="border-line-1 flex items-center gap-2 border-b border-dashed px-5 pt-1 pb-2.5">
          <Paperclip size={14} className="text-accent flex-none" />
          <span className="text-ink-1 min-w-0 flex-1 truncate text-[14.5px] font-bold">
            {referenceCard?.references[0]?.title ?? flashcardTranslator.t("ui.references")}
          </span>
        </header>
        <SnapSheet.FixedFooterScroll className="px-5 pt-2 pb-6">
          {/* 用完整编辑器只读渲染（同内容详情页）：RichContent 只认基础节点，
              桌面端建的 tabs/表格/图片等富节点会被降级成纯文本 */}
          {referenceCard?.references[0]?.content ? (
            <Editor
              kit={contentKit}
              initValue={referenceCard.references[0].content.content as Descendant[]}
              className="text-ink-1 min-h-[160px] w-full text-[14px] leading-[1.8] font-medium outline-none"
            />
          ) : (
            <div className="text-ink-3 py-6 text-center text-[13px] font-semibold">
              {flashcardTranslator.t("ui.theSourceContentWasDeleted")}
            </div>
          )}
        </SnapSheet.FixedFooterScroll>
      </SnapSheet>
    </div>
  );
}
