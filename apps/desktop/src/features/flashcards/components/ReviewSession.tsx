import { resolveActiveClozeGroup } from "@tau/shared/flashcard-cloze";
/**
 * 沉浸复习 · 一整张纸即题卡：纸顶边一条进度细线 + 顶栏（结束 · 范围 · 本轮评分分布 · 进度）→
 * 中部题目区（720px 内容列，短时垂直居中、超高时顶对齐滚动）→ 纸底停靠操作区（作答 / 评分 + 键位提示），
 * 评分条固定在纸底，不随题目长短上下跳。队列在开始时定格，编辑后的卡面实时反映。
 *
 * 流程：作答（单选 / 判断选即提交；多选 / 填空需提交；问答可写可不写）→ 翻面（判定 · 答案 · AI 评判 ·
 * 解析 · 参考资料——点开从右侧抽屉阅读）→ 评分（1–4，按钮上是下次间隔；推荐评分描边，Space 采用）→ 下一张。
 * 问答题只在已配置模型、且写了答案时调用 AI 评判，按分数推荐评分；未配置则由用户自评。
 * 键位：A–F 选项 · ↵ 提交 · Space 显示答案 / 采用推荐 · 1–4 评分 · E 编辑 · S 暂停本卡 · ⌘Z 撤销上一张 · Esc 结束。
 */

import { flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  resolveDeckSchedule,
  type FlashcardScheduleConfig,
} from "@tau/shared/flashcard-schedule";
import type { ClozeReviewMode } from "@tau/shared/flashcard-cloze";
import {
  extractSourceAnchor,
  type FlashcardSourceAnchor,
} from "@tau/shared/flashcard-source-anchor";
import type { Flashcard, FlashcardDeck } from "@/types";
import { extractPlainText } from "@/utils/flashcard";
import { Button, Segmented, cn } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import { Layers, Shuffle, Sparkles, X } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { RATINGS, blanksOf, submitsOnPick } from "../model";
import type { FlashcardMutations } from "../queries";
import { RATING_BG } from "../reviewStyles";
import { DeckMark } from "./FlashcardBits";
import { AnswerActions } from "./review/AnswerActions";
import { CardBack } from "./review/CardBack";
import { CardFront } from "./review/CardFront";
import { CardMeta } from "./review/CardMeta";
import { DoneSummary } from "./review/DoneSummary";
import { KeyHints } from "./review/KeyHints";
import { RatingBar } from "./review/RatingBar";
import { ReferenceDrawer } from "./review/ReferenceDrawer";

import { useFlashcardTts } from "../hooks/useFlashcardTts";
import { useReviewKeyboard } from "../hooks/useReviewKeyboard";
import { useReviewSession } from "../hooks/useReviewSession";

function extractFrontSpeechText(card: Flashcard): string {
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
    return walk(card.prompt as unknown[])
      .replace(/\s+/g, " ")
      .trim();
  }
  return extractPlainText(card.prompt).replace(/\s+/g, " ").trim();
}

function extractBackSpeechText(card: Flashcard): string {
  if (card.type === "qa") {
    const rich = Array.isArray(card.data.answerRich) ? extractPlainText(card.data.answerRich) : "";
    return (rich || card.data.answer || "").replace(/\s+/g, " ").trim();
  }
  if (card.type === "cloze") {
    const active = blanksOf(card.prompt, card.data.clozeGroup);
    return active.map(b => b.answer).join("；");
  }
  if (card.type === "boolean") {
    return (card.data.booleanAnswer ?? true)
      ? flashcardsTranslator.t("ui.true")
      : flashcardsTranslator.t("ui.false");
  }
  const correct = (card.data.options ?? []).filter(o => o.isCorrect).map(o => o.label);
  return correct.join("；");
}

export function ReviewSession({
  queue,
  cardsById,
  excludedCardIds,
  decksById,
  scope,
  mode = "scheduled",
  sessionTitle,
  globalSchedule = DEFAULT_FLASHCARD_SCHEDULE,
  schedule = DEFAULT_FLASHCARD_SCHEDULE,
  mutations,
  onEdit,
  onReschedule,
  onExit,
}: {
  queue: number[];
  cardsById: Map<number, Flashcard>;
  excludedCardIds: ReadonlySet<number>;
  decksById: Map<number, FlashcardDeck>;
  scope: FlashcardDeck | null;
  mode?: "scheduled" | "practice";
  sessionTitle?: string;
  globalSchedule?: FlashcardScheduleConfig;
  schedule?: FlashcardScheduleConfig;
  mutations: FlashcardMutations;
  onEdit(card: Flashcard): void;
  onReschedule?(card: Flashcard): void;
  onExit(reviewed: number): void;
}) {
  useFlashcardsI18n();
  const session = useReviewSession({
    queue,
    cardsById,
    excludedCardIds,
    mode,
    schedule,
    mutations,
    onExit,
    scheduleForCard: card => resolveDeckSchedule(globalSchedule, decksById.get(card.deckId)?.meta),
  });
  const {
    order,
    index,
    cardTurn,
    card,
    relearnCount,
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
    bury,
    suspend,
    skip,
    pickOption,
    setHintShown,
    setAnswer,
    setRefId,
  } = session;
  const [activeAnchor, setActiveAnchor] = useState<FlashcardSourceAnchor | null>(null);
  const [sessionTtsRate, setSessionTtsRate] = useState<number | null>(null);
  const tts = useFlashcardTts();

  const cardSchedule = card
    ? resolveDeckSchedule(globalSchedule, decksById.get(card.deckId)?.meta)
    : schedule;
  const effectiveTtsRate = sessionTtsRate ?? cardSchedule.ttsRate;
  const cardSourceAnchor = card ? extractSourceAnchor(card.data) : null;

  const cycleTtsRate = useCallback(() => {
    const rates = [0.8, 1, 1.25, 1.5];
    const current = sessionTtsRate ?? cardSchedule.ttsRate;
    const idx = rates.findIndex(r => Math.abs(r - current) < 0.05);
    const next = rates[(idx + 1) % rates.length];
    setSessionTtsRate(next);
  }, [sessionTtsRate, cardSchedule.ttsRate]);

  const toggleSourceAnchor = useCallback(() => {
    if (!cardSourceAnchor) return;
    setRefId(null);
    setActiveAnchor(prev => (prev ? null : cardSourceAnchor));
  }, [cardSourceAnchor, setRefId]);

  const toggleSpeak = useCallback(() => {
    if (!card) return;
    if (tts.speaking || tts.loading) {
      tts.stop();
      return;
    }
    const text = revealed
      ? extractBackSpeechText(card) || extractFrontSpeechText(card)
      : extractFrontSpeechText(card);
    if (text) tts.speak(text, effectiveTtsRate);
  }, [card, revealed, tts, effectiveTtsRate]);

  useReviewKeyboard({
    card,
    displayOptions,
    revealed,
    suggestion,
    busy,
    submit,
    rate,
    undo,
    bury: () => void bury(),
    suspend,
    pickOption,
    onEdit,
    onSpeak: toggleSpeak,
  });

  useEffect(() => {
    setActiveAnchor(null);
    tts.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 换卡时清理语境抽屉并停止上一张朗读
  }, [card?.id, cardTurn]);

  const lastAutoPlayedRef = useRef<string>("");
  useEffect(() => {
    if (!card) return;
    const phaseKey = `${card.id}:${cardTurn}:${revealed ? "back" : "front"}`;
    if (lastAutoPlayedRef.current === phaseKey) return;
    if (!revealed && cardSchedule.ttsAutoPlayFront) {
      const text = extractFrontSpeechText(card);
      if (text) {
        lastAutoPlayedRef.current = phaseKey;
        tts.speak(text, effectiveTtsRate);
      }
    } else if (revealed && cardSchedule.ttsAutoPlayBack) {
      const text = extractBackSpeechText(card);
      if (text) {
        lastAutoPlayedRef.current = phaseKey;
        tts.speak(text, effectiveTtsRate);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅随卡片/翻面及朗读配置触发自动朗读
  }, [
    card?.id,
    cardTurn,
    revealed,
    cardSchedule.ttsAutoPlayFront,
    cardSchedule.ttsAutoPlayBack,
    effectiveTtsRate,
  ]);

  /* 新卡出现时聚焦首个作答输入（填空打字模式） */
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (revealed || clozeMode !== "type") return;
    const first = stageRef.current?.querySelector<HTMLElement>(
      "[data-cloze] input[data-cloze-input]"
    );
    first?.focus();
  }, [card?.id, revealed, clozeMode]);

  const total = order.length;
  const done = index >= total;

  const progress = total ? (Math.min(index, total) / total) * 100 : 100;

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* 进度：贴纸顶边的一条细线，被纸的圆角自然裁出 */}
        <div
          role="progressbar"
          aria-label={flashcardsTranslator.t("ui.reviewProgress")}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={Math.min(index, total)}
          className="absolute inset-x-0 top-0 h-0.5"
        >
          <i
            className="bg-accent ease-tau-out block h-full transition-[width] duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>

        {/* 顶栏：左侧「结束 · 范围」，右侧「评分分布 · 进度」；右侧与页头同为 32px 边距 */}
        <div className="mt-5 flex h-10 flex-none items-center gap-3 pr-8 pl-6">
          <Button size="sm" variant="ghost" icon={X} onClick={exit} disabled={busy}>
            {flashcardsTranslator.t("ui.finish")}
          </Button>
          <span className="text-ink-2 text-tau-meta inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
            {sessionTitle ? (
              <>
                <Sparkles className="text-accent size-[14px]" strokeWidth={1.75} />
                <span className="truncate">{sessionTitle}</span>
              </>
            ) : scope ? (
              <>
                <DeckMark deck={scope} size="sm" />
                <span className="truncate">{scope.name}</span>
              </>
            ) : (
              <>
                <Layers className="size-[14px]" strokeWidth={1.75} />
                {flashcardsTranslator.t("ui.allDecks")}
              </>
            )}
          </span>
          {mode === "practice" && (
            <span className="bg-accent-soft text-accent-text shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap">
              {flashcardsTranslator.t("review.practiceBadge")}
            </span>
          )}
          <span className="flex-1" />
          {card?.type === "cloze" && (
            <div className="flex items-center gap-1.5">
              <Segmented
                size="sm"
                label={flashcardsTranslator.t("ui.cloze")}
                value={clozeMode}
                onValueChange={(v: ClozeReviewMode) => setClozeMode(v)}
              >
                <Segmented.Item value="type" label={flashcardsTranslator.t("ui.clozeModeType")} />
                <Segmented.Item
                  value="reveal"
                  label={flashcardsTranslator.t("ui.clozeModeReveal")}
                />
              </Segmented>
              {clozeMode === "type" && (
                <button
                  type="button"
                  aria-pressed={fuzzyCloze}
                  title={flashcardsTranslator.t("ui.clozeFuzzyHint")}
                  onClick={toggleFuzzyCloze}
                  className={cn(
                    "ease-tau-out inline-flex h-7 items-center rounded-[8px] px-2 text-[11.5px] font-medium whitespace-nowrap transition-colors",
                    fuzzyCloze
                      ? "bg-selected text-accent-text"
                      : "text-ink-3 hover:bg-hover hover:text-ink-2"
                  )}
                >
                  {flashcardsTranslator.t("ui.clozeFuzzy")}
                </button>
              )}
            </div>
          )}
          {(card?.type === "single-choice" || card?.type === "multiple-choice") && (
            <button
              type="button"
              aria-pressed={shuffleOptions}
              title={flashcardsTranslator.t("ui.shuffleOptionsHint")}
              onClick={toggleShuffleOptions}
              className={cn(
                "ease-tau-out inline-flex h-7 items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors",
                shuffleOptions
                  ? "bg-selected text-accent-text"
                  : "text-ink-3 hover:bg-hover hover:text-ink-2"
              )}
            >
              <Shuffle className="size-[13px]" strokeWidth={1.75} />
              {flashcardsTranslator.t("ui.shuffleOptions")}
            </button>
          )}
          <span className="bg-page inline-flex items-center gap-2.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium tabular-nums">
            <span
              className={cn("text-info", card?.status === "new" && "underline underline-offset-2")}
            >
              {flashcardsTranslator.t("review.queueNew", { count: remainingBreakdown.fresh })}
            </span>
            <span
              className={cn(
                "text-warn",
                card?.status === "learning" && "underline underline-offset-2"
              )}
            >
              {flashcardsTranslator.t("review.queueLearning", {
                count: remainingBreakdown.learning,
              })}
            </span>
            <span
              className={cn("text-ok", card?.status === "review" && "underline underline-offset-2")}
            >
              {flashcardsTranslator.t("review.queueReview", { count: remainingBreakdown.review })}
            </span>
          </span>
          <span
            className="text-ink-3 flex gap-2.5 text-[11.5px] tabular-nums"
            aria-label={flashcardsTranslator.t("ui.ratingDistributionThisSession")}
          >
            {RATINGS.map(r => (
              <span
                key={r.value}
                className="inline-flex items-center gap-1"
                title={flashcardsTranslator.t(r.message)}
              >
                <i className={cn("size-1.5 rounded-full", RATING_BG[r.value])} />
                {dist[r.value]}
              </span>
            ))}
          </span>
          <span className="text-ink-2 text-tau-meta whitespace-nowrap tabular-nums">
            {done ? (
              `${total} / ${total}`
            ) : (
              <>
                <b className="text-ink-1 font-semibold">{index + 1}</b> / {total}
              </>
            )}
          </span>
        </div>

        {/* 题目区：flex 列 + 内层 margin:auto，短时垂直居中、超高时退化为顶对齐滚动而不被裁切 */}
        <FadeScroll className="flex min-h-0 flex-1 flex-col px-8 pt-6 pb-8">
          <div ref={stageRef} className="m-auto w-full max-w-[720px]">
            {done ? (
              <DoneSummary
                dist={dist}
                reviewed={history.length}
                minutes={Math.max(1, Math.round((Date.now() - startedAt.current) / 60_000))}
                onUndo={history.length ? () => void undo() : undefined}
                onExit={exit}
              />
            ) : card ? (
              <motion.div
                key={card.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              >
                <CardMeta
                  card={card}
                  deck={decksById.get(card.deckId)}
                  relearnCount={relearnCount}
                  leechThreshold={cardSchedule.leechThreshold}
                  siblingsAutoBury={Boolean(card.data.siblingGroupId && cardSchedule.burySiblings)}
                  sourceAnchor={cardSourceAnchor}
                  sourceAnchorOpen={activeAnchor !== null}
                  onToggleSourceAnchor={cardSourceAnchor ? toggleSourceAnchor : undefined}
                  canUndo={history.length > 0}
                  busy={busy}
                  ttsSpeaking={tts.speaking}
                  ttsLoading={tts.loading}
                  ttsRate={effectiveTtsRate}
                  onToggleSpeak={toggleSpeak}
                  onCycleTtsRate={cycleTtsRate}
                  onEdit={() => onEdit(card)}
                  onBury={() => void bury()}
                  onReschedule={onReschedule ? () => onReschedule(card) : undefined}
                  onSuspend={suspend}
                  onUndo={() => void undo()}
                  onSkip={skip}
                />
                <CardFront
                  card={card}
                  options={displayOptions}
                  answer={answer}
                  revealed={revealed}
                  clozeMode={clozeMode}
                  fuzzyCloze={fuzzyCloze}
                  tappedBlanks={tappedBlanks}
                  hintShown={hintShown}
                  onShowHint={() => setHintShown(true)}
                  onAnswer={setAnswer}
                  onToggleTapBlank={toggleTapBlank}
                  onPick={pickOption}
                  onSubmit={submit}
                />
                {revealed && (
                  <CardBack
                    card={card}
                    answer={answer}
                    correct={correct}
                    judgement={judgement}
                    activeRef={refId}
                    activeAnchorOpen={activeAnchor !== null}
                    onOpenRef={nextId => {
                      setActiveAnchor(null);
                      setRefId(nextId);
                    }}
                    onOpenAnchor={anchor => {
                      setRefId(null);
                      setActiveAnchor(anchor);
                    }}
                  />
                )}
              </motion.div>
            ) : null}
          </div>
        </FadeScroll>

        {/* 操作区：停靠纸底，同底色不加横线；上沿渐隐让题目自然没入（同日记输入条） */}
        {!done && card && (
          <div className="relative flex-none px-8 pt-2 pb-5 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-7 before:bg-gradient-to-t before:from-[var(--tau-bg-surface)] before:to-transparent">
            <div className="mx-auto w-full max-w-[720px]">
              {/* 定高槽位：作答按钮行与评分条同高，切换时纸底不跳 */}
              <div className="flex min-h-[54px] flex-col justify-center">
                {revealed ? (
                  <RatingBar
                    card={card}
                    schedule={cardSchedule}
                    practiceOnly={mode === "practice"}
                    suggestion={suggestion}
                    busy={busy}
                    onRate={r => void rate(r)}
                  />
                ) : submitsOnPick(card) ? (
                  // 选即提交：没有按钮，键位提示独占这一行（不再重复一句操作说明）
                  <KeyHints card={card} revealed={false} className="mt-0" />
                ) : (
                  <AnswerActions card={card} onSubmit={() => submit()} />
                )}
              </div>
              {(revealed || !submitsOnPick(card)) && <KeyHints card={card} revealed={revealed} />}
            </div>
          </div>
        )}
      </div>
      <ReferenceDrawer
        reference={card?.references.find(r => r.id === refId) ?? null}
        sourceAnchor={activeAnchor}
        loadCard={mutations.getCard}
        onClose={() => {
          setRefId(null);
          setActiveAnchor(null);
        }}
      />
    </div>
  );
}
