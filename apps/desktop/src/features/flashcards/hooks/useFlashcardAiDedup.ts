import { useEffect, useMemo, useState } from "react";
import { useMemoizedFn } from "ahooks";
import {
  DEFAULT_AI_GENERATION_OPTIONS,
  matchCandidateAgainstExisting,
  type AiFlashcardGenerationOptions,
  type DedupExistingCardLike,
  type DedupMatchResult,
  type DedupResolution,
} from "@tau/shared/flashcard-generation";
import { getDeckSubtreeIds } from "@tau/shared/flashcard-schedule";
import * as flashcardCommands from "@/commands/flashcard";
import { extractPlainText } from "@/utils/flashcard";
import type { Flashcard, FlashcardDeck } from "@/types";
import { toast } from "@tau/ui";
import { flashcardsTranslator } from "../i18n";
import type { GeneratedFlashcard } from "./useFlashcardGeneration";

function candidateAnswerText(card: GeneratedFlashcard): string {
  if (card.type === "qa") return card.data?.answer ?? "";
  if (card.type === "boolean") return card.data?.booleanAnswer ? "true" : "false";
  if (card.type === "single-choice" || card.type === "multiple-choice") {
    return (card.data?.options ?? [])
      .filter(o => o.isCorrect)
      .map(o => o.label)
      .join(" ");
  }
  if (card.type === "cloze") {
    return (card.data?.blanks ?? []).map(b => b.answer).join(" ");
  }
  return "";
}

function existingCardAnswerText(card: Flashcard): string {
  if (card.type === "qa") return card.data?.answer ?? "";
  if (card.type === "boolean") return card.data?.booleanAnswer ? "true" : "false";
  if (card.type === "single-choice" || card.type === "multiple-choice") {
    return (card.data?.options ?? [])
      .filter(o => o.isCorrect)
      .map(o => o.label)
      .join(" ");
  }
  return (card.data?.blanks ?? []).map(b => b.answer).join(" ");
}

/**
 * AI 制卡共享可控参数 + 双层去重（词面即时 + 可选语义向量融合）状态管理，
 * 供正文/选区制卡会话与对话制卡弹窗复用。
 */
export function useFlashcardAiDedup({
  open,
  database,
  selectedDeck,
  generatedCards,
  isGenerating,
}: {
  open: boolean;
  database: string;
  selectedDeck: FlashcardDeck | null;
  generatedCards: GeneratedFlashcard[];
  isGenerating: boolean;
}) {
  const [genOptions, setGenOptionsState] = useState<AiFlashcardGenerationOptions>(
    DEFAULT_AI_GENERATION_OPTIONS
  );
  const [availableDecks, setAvailableDecks] = useState<FlashcardDeck[]>([]);
  const scopeKey = `${database}:${selectedDeck?.id ?? ""}:${availableDecks.map(d => `${d.id}:${JSON.stringify(d.meta)}`).join("|")}`;
  const [existingScope, setExistingScope] = useState<{
    key: string;
    cards: DedupExistingCardLike[];
  }>({ key: "", cards: [] });
  const existingCardsInScope = useMemo(
    () => (existingScope.key === scopeKey ? existingScope.cards : []),
    [existingScope, scopeKey]
  );
  const dedupReady =
    !genOptions.enableDedup ||
    (availableDecks.some(d => d.id === selectedDeck?.id) && existingScope.key === scopeKey);
  const [semanticResult, setSemanticResult] = useState<{
    key: string;
    scores: Record<string, Record<number, number>>;
  }>({ key: "", scores: {} });
  const [manualResolutions, setManualResolutions] = useState<Record<string, DedupResolution>>({});

  // 加载卡组列表用于弹窗顶部内联 @tau/ui Select 切换与子树去重
  useEffect(() => {
    if (!open) return;
    if (typeof flashcardCommands.listFlashcardDecks !== "function") return;
    let cancelled = false;
    void flashcardCommands
      .listFlashcardDecks()
      .then(decks => {
        if (!cancelled && Array.isArray(decks)) setAvailableDecks(decks);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, database]);

  // 加载目标卡组及其子树下已有卡片摘要用于去重比对
  useEffect(() => {
    if (!open || !selectedDeck || !genOptions.enableDedup) {
      setExistingScope(prev => (prev.key === "" ? prev : { key: "", cards: [] }));
      setSemanticResult(prev => (prev.key === "" ? prev : { key: "", scores: {} }));
      return;
    }
    if (typeof flashcardCommands.listFlashcards !== "function") return;
    let cancelled = false;
    const subtreeIds =
      availableDecks.length > 0
        ? new Set(getDeckSubtreeIds(availableDecks, selectedDeck.id))
        : new Set([selectedDeck.id]);
    void flashcardCommands
      .listFlashcards({ summaryOnly: true, includeReferenceContent: false })
      .then(allCards => {
        if (cancelled || !Array.isArray(allCards)) return;
        const scoped: DedupExistingCardLike[] = allCards
          .filter(c => subtreeIds.has(c.deckId))
          .map(c => ({
            id: c.id,
            deckId: c.deckId,
            promptText: c.isSummary ? (c.promptPreview ?? "") : extractPlainText(c.prompt),
            answerText: c.isSummary ? (c.answerPreview ?? "") : existingCardAnswerText(c),
            stability: c.memoryStability ?? null,
            reviewCount: c.reviewCount ?? 0,
          }));
        setExistingScope({ key: scopeKey, cards: scoped });
      })
      .catch(error => {
        if (!cancelled) {
          console.warn("[flashcards] 去重卡片加载失败", error);
          toast.error(flashcardsTranslator.t("ui.couldNotLoadFlashcards"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedDeck, availableDecks, genOptions.enableDedup, database, scopeKey]);

  const candidatePayload = useMemo(
    () =>
      generatedCards.map(c => ({
        id: c.id,
        text: `${extractPlainText(c.prompt)} ${candidateAnswerText(c)}`.trim(),
      })),
    [generatedCards]
  );
  const candidateSignature = candidatePayload.map(c => `${c.id}:${c.text}`).join("\n");
  const semanticKey = `${scopeKey}:${candidateSignature}`;
  const semanticScoreMap = useMemo(
    () => (semanticResult.key === semanticKey ? semanticResult.scores : {}),
    [semanticResult, semanticKey]
  );

  // 生成完成后按需请求可选语义向量相似度（未配置嵌入模型时主进程立即返回空对象）
  useEffect(() => {
    if (
      !open ||
      !genOptions.enableDedup ||
      isGenerating ||
      candidatePayload.length === 0 ||
      existingCardsInScope.length === 0
    ) {
      setSemanticResult(prev => (prev.key === "" ? prev : { key: "", scores: {} }));
      return;
    }
    if (typeof flashcardCommands.computeFlashcardSemanticDedup !== "function") {
      return;
    }
    let cancelled = false;
    const existing = existingCardsInScope.slice(0, 80).map(e => ({
      id: e.id,
      text: `${e.promptText} ${e.answerText ?? ""}`.trim(),
    }));
    void flashcardCommands
      .computeFlashcardSemanticDedup({ candidates: candidatePayload, existing })
      .then(result => {
        if (!cancelled && result && typeof result === "object") {
          setSemanticResult({ key: semanticKey, scores: result });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 用稳定内容签名避免调用方每次渲染重建数组触发重复计算
  }, [
    open,
    genOptions.enableDedup,
    isGenerating,
    candidateSignature,
    existingCardsInScope,
    semanticKey,
  ]);

  // 计算每张候选卡的去重结果（融合词面 + 语义分）
  const dedupMatches = useMemo<Record<string, DedupMatchResult>>(() => {
    if (!genOptions.enableDedup || existingCardsInScope.length === 0) return {};
    const map: Record<string, DedupMatchResult> = {};
    for (const card of generatedCards) {
      const rawSemantic = semanticScoreMap[card.id];
      const semanticMap = rawSemantic
        ? new Map<number, number>(
            Object.entries(rawSemantic).map(([idStr, score]) => [Number(idStr), score])
          )
        : undefined;
      map[card.id] = matchCandidateAgainstExisting(
        {
          promptText: extractPlainText(card.prompt),
          answerText: candidateAnswerText(card),
        },
        existingCardsInScope,
        semanticMap
      );
    }
    return map;
  }, [generatedCards, existingCardsInScope, genOptions.enableDedup, semanticScoreMap]);

  // 解析每张候选卡的最终处置（优先用户显式选择 -> 去重推荐 -> checkbox 状态）
  const resolutions = useMemo<Record<string, DedupResolution>>(() => {
    const out: Record<string, DedupResolution> = {};
    for (const card of generatedCards) {
      const explicit = manualResolutions[card.id];
      if (explicit) {
        out[card.id] = explicit;
      } else if (genOptions.enableDedup && dedupMatches[card.id]) {
        out[card.id] = dedupMatches[card.id].defaultResolution;
      } else {
        out[card.id] = card.selected ? "add" : "skip";
      }
    }
    return out;
  }, [generatedCards, manualResolutions, dedupMatches, genOptions.enableDedup]);

  const setCardResolution = useMemoizedFn((cardId: string, resolution: DedupResolution) => {
    setManualResolutions(prev => ({ ...prev, [cardId]: resolution }));
  });

  const keepOnlyNovel = useMemoizedFn(() => {
    const next: Record<string, DedupResolution> = {};
    for (const card of generatedCards) {
      const match = dedupMatches[card.id];
      next[card.id] = !match || match.verdict === "new" ? "add" : "skip";
    }
    setManualResolutions(next);
  });

  const setGenOptions = useMemoizedFn((patch: Partial<AiFlashcardGenerationOptions>) => {
    setGenOptionsState(prev => ({ ...prev, ...patch }));
  });

  const markAllAdd = useMemoizedFn(() => {
    const next: Record<string, DedupResolution> = {};
    for (const card of generatedCards) next[card.id] = "add";
    setManualResolutions(next);
  });

  const markAllSkip = useMemoizedFn(() => {
    const next: Record<string, DedupResolution> = {};
    for (const card of generatedCards) next[card.id] = "skip";
    setManualResolutions(next);
  });

  const resetManualResolutions = useMemoizedFn(() => {
    setManualResolutions({});
  });

  const resetAll = useMemoizedFn(() => {
    setManualResolutions({});
    setExistingScope({ key: "", cards: [] });
    setSemanticResult({ key: "", scores: {} });
  });

  return {
    genOptions,
    dedupReady,
    setGenOptions,
    availableDecks,
    dedupMatches,
    resolutions,
    setCardResolution,
    keepOnlyNovel,
    markAllAdd,
    markAllSkip,
    resetManualResolutions,
    resetAll,
  };
}
