import { FlashcardsError } from "../errors";
import { useState, useRef, useCallback, useEffect } from "react";
import type { Descendant } from "slate";
import { useMemoizedFn, useThrottleFn } from "ahooks";
import { piStreamText, type PiChatHandle } from "@/services/piLLM";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import { notifyAiTask } from "@/services/notifications/aiNotify";
import { getMarkdown } from "@/utils/markdown";
import {
  buildFlashcardGenerationSystemPrompt,
  buildFlashcardGenerationUserPrompt,
} from "@/constants/prompts";
import type { AiFlashcardGenerationOptions } from "@tau/shared/flashcard-generation";
import { Role } from "@/constants";
import type { LLMProviderSetting, LLMModelSetting, PiThinkingLevel } from "@/types/pi-llm";
import type { RequestMessage } from "@/types";
import type { FlashcardType, FlashcardData, FlashcardDifficulty } from "@/types/flashcard";
import { parseFlashcardResponse } from "../generation/parse";
import type { FlashcardGenerator } from "@/services/flashcard-creation";

export interface GeneratedFlashcard {
  id: string;
  type: FlashcardType;
  prompt: Descendant[];
  detail: Descendant[];
  difficulty: FlashcardDifficulty;
  tags: string[];
  data: FlashcardData;
  selected: boolean;
  /** AI 标记为双向记忆卡（保存时自动拆为正反联卡） */
  reversible?: boolean;
}

interface UseFlashcardGenerationResult {
  generatedCards: GeneratedFlashcard[];
  isGenerating: boolean;
  isPending: boolean;
  error: Error | null;
  rawOutput: string;
  startGeneration: (content: Descendant[], options?: AiFlashcardGenerationOptions) => void;
  stopGeneration: () => void;
  toggleCardSelection: (cardId: string) => void;
  selectAll: () => void;
  deselectAll: () => void;
  removeCard: (cardId: string) => void;
  updateCard: (
    cardId: string,
    updates: Partial<Omit<GeneratedFlashcard, "id" | "selected">>
  ) => void;
  reset: () => void;
}

export const useFlashcardGeneration = (
  provider: LLMProviderSetting | null,
  model: LLMModelSetting | null,
  generate?: FlashcardGenerator,
  thinkingLevel?: PiThinkingLevel
): UseFlashcardGenerationResult => {
  const [generatedCards, setGeneratedCards] = useState<GeneratedFlashcard[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isPending, setIsPending] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [rawOutput, setRawOutput] = useState("");
  const chatHandleRef = useRef<PiChatHandle | null>(null);
  const accumulatedRef = useRef<string>("");
  const generationRevision = useRef(0);
  const pluginGeneration = useRef<AbortController | null>(null);

  const { run: throttledParse, cancel: cancelParse } = useThrottleFn(
    (text: string) => {
      setRawOutput(text);
      // Try to parse as we receive chunks
      try {
        const cards = parseFlashcardResponse(text);
        setGeneratedCards(cards);
      } catch {
        // Not yet valid JSON, continue accumulating
      }
    },
    { wait: 200 }
  );

  const startGeneration = useMemoizedFn(
    (content: Descendant[], options?: AiFlashcardGenerationOptions) => {
      if (!generate && (!provider || !model)) {
        setError(new FlashcardsError("未配置闪卡模型", "ui.noFlashcardModelConfigured"));
        return;
      }

      const revision = ++generationRevision.current;
      chatHandleRef.current?.cancel();
      pluginGeneration.current?.abort();
      cancelParse();
      setIsGenerating(true);
      setIsPending(true);
      setError(null);
      setGeneratedCards([]);
      setRawOutput("");
      accumulatedRef.current = "";

      if (generate) {
        const controller = new AbortController();
        pluginGeneration.current = controller;
        void generate(content, controller.signal, options)
          .then(drafts => {
            if (revision !== generationRevision.current || controller.signal.aborted) return;
            const cards = parseFlashcardResponse(JSON.stringify(drafts));
            setGeneratedCards(cards);
            notifyAiTask({
              id: "flashcard-generation",
              mode: "unfocused-only",
              title: aiNotifyText("flashcards.doneTitle"),
              body: aiNotifyText("flashcards.doneBody", { count: cards.length }),
              source: aiNotifyText("source.flashcards"),
              icon: "sparkles",
              tone: "ok",
            });
          })
          .catch(error => {
            if (revision !== generationRevision.current || controller.signal.aborted) return;
            const failure =
              error instanceof Error
                ? error
                : new FlashcardsError("闪卡生成失败", "ui.couldNotGenerateFlashcards");
            setError(failure);
            notifyAiTask({
              id: "flashcard-generation",
              mode: "unfocused-only",
              title: aiNotifyText("flashcards.failedTitle"),
              body: failure.message,
              source: aiNotifyText("source.flashcards"),
              icon: "sparkles",
              tone: "danger",
              sticky: true,
            });
          })
          .finally(() => {
            if (revision !== generationRevision.current) return;
            pluginGeneration.current = null;
            setIsGenerating(false);
            setIsPending(false);
          });
        return;
      }
      if (!provider || !model) return;
      const markdown = getMarkdown(content);

      const messages: RequestMessage[] = [
        {
          role: Role.System,
          content: [{ type: "text", text: buildFlashcardGenerationSystemPrompt(options) }],
        },
        {
          role: Role.User,
          content: [{ type: "text", text: buildFlashcardGenerationUserPrompt(markdown, options) }],
        },
      ];

      const handle = piStreamText(
        {
          provider,
          model,
          ...(thinkingLevel ? { thinking: thinkingLevel } : {}),
          messages,
          source: { feature: "flashcardGeneration" },
        },
        ({ text }) => {
          if (revision !== generationRevision.current) return;
          setIsPending(false);
          accumulatedRef.current = text;
          throttledParse(text);
        }
      );
      chatHandleRef.current = handle;
      void handle.result.then(result => {
        if (revision !== generationRevision.current) return;
        chatHandleRef.current = null;
        if (result.ok && !result.aborted) {
          setIsGenerating(false);
          setIsPending(false);
          throttledParse.flush();

          try {
            const cards = parseFlashcardResponse(result.text);
            setGeneratedCards(cards);
            setRawOutput(result.text);
            notifyAiTask({
              id: "flashcard-generation",
              mode: "unfocused-only",
              title: aiNotifyText("flashcards.doneTitle"),
              body: aiNotifyText("flashcards.doneBody", { count: cards.length }),
              source: aiNotifyText("source.flashcards"),
              icon: "sparkles",
              tone: "ok",
            });
          } catch (err) {
            const parseErr = new FlashcardsError(
              `解析闪卡失败: ${(err as Error).message}`,
              "error.parseFailed",
              err
            );
            setError(parseErr);
            setRawOutput(result.text);
            notifyAiTask({
              id: "flashcard-generation",
              mode: "unfocused-only",
              title: aiNotifyText("flashcards.failedTitle"),
              body: parseErr.message,
              source: aiNotifyText("source.flashcards"),
              icon: "sparkles",
              tone: "danger",
              sticky: true,
            });
          }
          return;
        }
        if (!result.aborted) {
          setIsGenerating(false);
          setIsPending(false);
          const failure = new Error(result.error ?? "模型请求失败");
          setError(failure);
          notifyAiTask({
            id: "flashcard-generation",
            mode: "unfocused-only",
            title: aiNotifyText("flashcards.failedTitle"),
            body: failure.message,
            source: aiNotifyText("source.flashcards"),
            icon: "sparkles",
            tone: "danger",
            sticky: true,
          });
        }
      });
    }
  );

  const stopGeneration = useCallback(() => {
    generationRevision.current++;
    cancelParse();
    chatHandleRef.current?.cancel();
    chatHandleRef.current = null;
    pluginGeneration.current?.abort();
    pluginGeneration.current = null;
    setIsGenerating(false);
    setIsPending(false);
  }, [cancelParse]);

  useEffect(() => stopGeneration, [stopGeneration]);

  const toggleCardSelection = useCallback((cardId: string) => {
    setGeneratedCards(prev =>
      prev.map(card => (card.id === cardId ? { ...card, selected: !card.selected } : card))
    );
  }, []);

  const selectAll = useCallback(() => {
    setGeneratedCards(prev => prev.map(card => ({ ...card, selected: true })));
  }, []);

  const deselectAll = useCallback(() => {
    setGeneratedCards(prev => prev.map(card => ({ ...card, selected: false })));
  }, []);
  const removeCard = useCallback((cardId: string) => {
    setGeneratedCards(prev => prev.filter(card => card.id !== cardId));
  }, []);

  const updateCard = useCallback(
    (cardId: string, updates: Partial<Omit<GeneratedFlashcard, "id" | "selected">>) => {
      setGeneratedCards(prev =>
        prev.map(card => (card.id === cardId ? { ...card, ...updates } : card))
      );
    },
    []
  );

  const reset = useCallback(() => {
    stopGeneration();
    setGeneratedCards([]);
    setError(null);
    setRawOutput("");
    accumulatedRef.current = "";
  }, [stopGeneration]);

  return {
    generatedCards,
    isGenerating,
    isPending,
    error,
    rawOutput,
    startGeneration,
    stopGeneration,
    toggleCardSelection,
    selectAll,
    deselectAll,
    removeCard,
    updateCard,
    reset,
  };
};

export default useFlashcardGeneration;
