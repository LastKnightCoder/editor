import { flashcardsDisplayContext, flashcardsTranslator } from "../i18n";
import { formatSpan } from "../format";
import useAnswerJudgement from "@/hooks/useAnswerJudgement";
import { useOverlayDismiss } from "@/page/PageProvider";
import type {
  Flashcard,
  FlashcardOption,
  FlashcardReviewRating,
  FlashcardScheduleConfig,
  FlashcardUndoReviewPayload,
} from "@/types";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  MINUTE_MS,
  orderReviewSessionCards,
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
import { toast } from "@tau/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RATING_MESSAGE, judgeAnswer, suggestRating, type ReviewAnswer } from "../model";
import type { FlashcardMutations } from "../queries";
import { EMPTY_DIST } from "../reviewStyles";

interface HistoryEntry {
  prevOrder: number[];
  prevIndex: number;
  prevRelearnCounts: Record<number, number>;
  cardId: number;
  rating: FlashcardReviewRating;
  receipt: FlashcardUndoReviewPayload;
}

type SubmitOutcome =
  | { undo: FlashcardUndoReviewPayload; isInSessionStep?: boolean; card?: Flashcard }
  | FlashcardUndoReviewPayload;

function normalizeSubmitOutcome(raw: SubmitOutcome | undefined | null): {
  undo: FlashcardUndoReviewPayload;
  isInSessionStep: boolean;
  card?: Flashcard;
} {
  if (raw && typeof raw === "object" && "undo" in raw) {
    return {
      undo: raw.undo,
      isInSessionStep: Boolean(raw.isInSessionStep),
      card: raw.card,
    };
  }
  return { undo: raw as FlashcardUndoReviewPayload, isInSessionStep: false };
}

export function useReviewSession({
  queue,
  cardsById,
  schedule = DEFAULT_FLASHCARD_SCHEDULE,
  scheduleForCard,
  mutations,
  onExit,
}: {
  queue: number[];
  cardsById: Map<number, Flashcard>;
  schedule?: FlashcardScheduleConfig;
  scheduleForCard?(card: Flashcard): FlashcardScheduleConfig;
  mutations: {
    submitReview(card: Flashcard, rating: FlashcardReviewRating): Promise<SubmitOutcome>;
    undoReview: FlashcardMutations["undoReview"];
    setSuspended: FlashcardMutations["setSuspended"];
  };
  onExit(reviewed: number): void;
}) {
  const [order, setOrder] = useState(queue);
  const [index, setIndex] = useState(0);
  const [relearnCounts, setRelearnCounts] = useState<Record<number, number>>({});
  const [revealed, setRevealed] = useState(false);
  const [answer, setAnswer] = useState<ReviewAnswer>({});
  const [correct, setCorrect] = useState<boolean | null>(null);
  const [hintShown, setHintShown] = useState(false);
  const [refId, setRefId] = useState<number | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [shuffleOptions, setShuffleOptions] = useState(() => readShuffleOptionsPreference());
  const [clozeMode, setClozeModeState] = useState<ClozeReviewMode>(() =>
    readClozeModePreference("type")
  );
  const [fuzzyCloze, setFuzzyClozeState] = useState<boolean>(() => readFuzzyClozePreference());
  const [tappedBlanks, setTappedBlanks] = useState<Record<string, boolean>>({});
  const [cardTurn, setCardTurn] = useState(0);
  const shuffleCacheRef = useRef<{ key: string; ids: string[] } | null>(null);
  const operationPending = useRef(false);
  const indexRef = useRef(index);
  indexRef.current = index;
  const startedAt = useRef(Date.now());
  const judgement = useAnswerJudgement();

  const dist = useMemo(() => {
    const out = { ...EMPTY_DIST };
    for (const h of history) out[h.rating]++;
    return out;
  }, [history]);

  // 已删除 / 已暂停的卡（复习中在别处改动）直接跳过
  const card = index < order.length ? cardsById.get(order[index]) : undefined;
  const resetJudgement = judgement.reset;
  const resetCard = useCallback(() => {
    setRevealed(false);
    setAnswer({});
    setCorrect(null);
    setHintShown(false);
    setRefId(null);
    setTappedBlanks({});
    setCardTurn(t => t + 1);
    resetJudgement();
  }, [resetJudgement]);
  const contentVersion = card
    ? JSON.stringify([card.type, card.prompt, card.detail, card.data])
    : "";
  const previousContent = useRef({ id: card?.id, version: contentVersion });
  useEffect(() => {
    if (
      previousContent.current.id === card?.id &&
      previousContent.current.version !== contentVersion
    )
      resetCard();
    previousContent.current = { id: card?.id, version: contentVersion };
  }, [card?.id, contentVersion, resetCard]);

  const toggleShuffleOptions = useCallback(() => {
    setShuffleOptions(prev => {
      const next = !prev;
      writeShuffleOptionsPreference(next);
      return next;
    });
  }, []);

  const setClozeMode = useCallback((mode: ClozeReviewMode) => {
    setClozeModeState(mode);
    writeClozeModePreference(mode);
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

  const displayOptions = useMemo<FlashcardOption[]>(() => {
    if (!card || (card.type !== "single-choice" && card.type !== "multiple-choice")) return [];
    const raw = card.data.options ?? [];
    if (!shuffleOptions || hasOptionLetterReference(raw)) return raw;
    const key = `${card.id}:${cardTurn}`;
    if (shuffleCacheRef.current?.key !== key) {
      shuffleCacheRef.current = { key, ids: computeShuffledOptionIds(raw) };
    }
    return resolveDisplayOptions(raw, shuffleCacheRef.current.ids);
  }, [card, cardTurn, shuffleOptions]);

  useEffect(() => {
    if (!busy && index < order.length && (!card || card.status === "suspended")) {
      setOrder(prev => prev.filter((_, i) => i !== index));
      resetCard();
    }
  }, [card, index, order.length, busy, resetCard]);

  const exit = () => {
    if (!operationPending.current) onExit(history.length);
  };
  useOverlayDismiss(exit);

  const aiScore =
    judgement.status === "success" && judgement.result ? judgement.result.score : null;
  const suggestion = card ? suggestRating(card, correct, aiScore) : null;

  const submit = (override?: ReviewAnswer) => {
    if (!card || revealed) return;
    const final = override ?? answer;
    if (override) setAnswer(override);
    setCorrect(judgeAnswer(card, final, { fuzzyCloze, clozeMode }));
    setRevealed(true);
    const text = final.qa?.trim();
    if (card.type === "qa" && text && judgement.isConfigured) void judgement.judge(text, card);
  };

  const rate = async (rating: FlashcardReviewRating) => {
    if (!card || !revealed || operationPending.current) return;
    operationPending.current = true;
    setBusy(true);
    const prevOrder = order;
    const prevIndex = index;
    const prevRelearnCounts = relearnCounts;
    try {
      const rawOutcome = await mutations.submitReview(card, rating);
      const {
        undo: receipt,
        isInSessionStep,
        card: updatedCard,
      } = normalizeSubmitOutcome(rawOutcome);
      setHistory(prev => [
        ...prev,
        { prevOrder, prevIndex, prevRelearnCounts, cardId: card.id, rating, receipt },
      ]);

      const nowMs = Date.now();
      const effectiveSchedule = scheduleForCard?.(card) ?? schedule;
      const learnAheadMs = effectiveSchedule.learnAheadMinutes * MINUTE_MS;
      const shouldRequeue =
        isInSessionStep && (!updatedCard || updatedCard.dueTime <= nowMs + learnAheadMs);

      if (shouldRequeue) {
        const pending = prevOrder
          .slice(prevIndex + 1)
          .map(id => cardsById.get(id))
          .filter((item): item is Flashcard => !!item);
        pending.push(updatedCard ?? { ...card, status: "learning", dueTime: nowMs });
        setOrder([
          ...prevOrder.slice(0, prevIndex + 1),
          ...orderReviewSessionCards(pending, nowMs).map(item => item.id),
        ]);
        setRelearnCounts(prev => ({ ...prev, [card.id]: (prev[card.id] ?? 0) + 1 }));
        if (updatedCard) {
          const spanMs = Math.max(MINUTE_MS, updatedCard.dueTime - nowMs);
          toast.info(
            flashcardsTranslator.t("review.requeuedStep", {
              span: formatSpan(spanMs, flashcardsDisplayContext()),
            })
          );
        }
      }

      resetCard();
      setIndex(prevIndex + 1);
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSubmitRating"));
    } finally {
      operationPending.current = false;
      setBusy(false);
    }
  };

  const undo = async () => {
    const last = history[history.length - 1];
    if (!last || operationPending.current) {
      if (!last) toast.info(flashcardsTranslator.t("ui.thereIsNoRatingToUndo"));
      return;
    }
    operationPending.current = true;
    setBusy(true);
    try {
      await mutations.undoReview(last.receipt);
      setHistory(prev => prev.slice(0, -1));
      setOrder(last.prevOrder);
      setIndex(last.prevIndex);
      setRelearnCounts(last.prevRelearnCounts);
      resetCard();
      toast.info(
        flashcardsTranslator.t("review.undoRating", {
          rating: flashcardsTranslator.t(RATING_MESSAGE[last.rating]),
        })
      );
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotUndo"));
    } finally {
      operationPending.current = false;
      setBusy(false);
    }
  };

  const suspend = async () => {
    if (!card || operationPending.current) return;
    operationPending.current = true;
    setBusy(true);
    const at = index;
    try {
      const pausedCard = await mutations.setSuspended(card, true);
      setOrder(prev => prev.filter((_, i) => i !== at));
      resetCard();
      toast.info(flashcardsTranslator.t("ui.cardSuspendedAndRemovedFromReview"), {
        action: {
          label: flashcardsTranslator.t("ui.undo"),
          onClick: async () => {
            if (operationPending.current) return;
            operationPending.current = true;
            setBusy(true);
            try {
              await mutations.setSuspended(pausedCard, false);
              setOrder(prev => {
                const at = indexRef.current;
                return [
                  ...prev.slice(0, at),
                  card.id,
                  ...prev.slice(at).filter(id => id !== card.id),
                ];
              });
              resetCard();
            } catch {
              toast.error(flashcardsTranslator.t("ui.couldNotResumeReview"));
            } finally {
              operationPending.current = false;
              setBusy(false);
            }
          },
        },
      });
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSuspendCard"));
    } finally {
      operationPending.current = false;
      setBusy(false);
    }
  };

  const skip = () => {
    if (!card || operationPending.current) return;
    setOrder(prev => [...prev.filter((_, i) => i !== index), card.id]);
    resetCard();
  };

  const pickOption = (id: string) => {
    if (!card || revealed) return;
    if (card.type === "single-choice") submit({ single: id });
    else {
      const current = answer.multi ?? [];
      setAnswer({ multi: current.includes(id) ? current.filter(x => x !== id) : [...current, id] });
    }
  };

  const remainingBreakdown = useMemo(() => {
    let fresh = 0;
    let learning = 0;
    let review = 0;
    for (let i = index; i < order.length; i++) {
      const c = cardsById.get(order[i]);
      if (!c) continue;
      if (c.status === "new") fresh += 1;
      else if (c.status === "learning") learning += 1;
      else if (c.status === "review") review += 1;
    }
    return { fresh, learning, review };
  }, [order, index, cardsById]);

  return {
    order,
    index,
    card,
    relearnCount: card ? (relearnCounts[card.id] ?? 0) : 0,
    remainingBreakdown,
    displayOptions,
    shuffleOptions,
    toggleShuffleOptions,
    clozeMode,
    setClozeMode,
    fuzzyCloze,
    toggleFuzzyCloze,
    tappedBlanks,
    toggleTapBlank,
    revealed,
    answer,
    correct,
    hintShown,
    refId,
    history,
    busy,
    startedAt,
    judgement,
    dist,
    suggestion,
    exit,
    submit,
    rate,
    undo,
    suspend,
    skip,
    pickOption,
    setHintShown,
    setAnswer,
    setRefId,
  };
}
