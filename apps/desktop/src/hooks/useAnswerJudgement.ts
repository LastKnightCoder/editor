import { useState, useCallback, useEffect, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { piCompleteChat } from "@/services/piLLM";
import useLLMConfig from "./useLLMConfig";
import {
  ANSWER_JUDGEMENT_SYSTEM_PROMPT,
  AnswerJudgementResponseError,
  buildAnswerJudgementUserPrompt,
  parseAnswerJudgementResponse,
} from "@tau/ai/flashcards";
import { Role } from "@/constants";
import type { RequestMessage } from "@/types";
import type { AIJudgementResult, AIJudgementStatus, Flashcard } from "@/types/flashcard";
import { extractPlainText } from "@/utils/flashcard";

interface UseAnswerJudgementResult {
  status: AIJudgementStatus;
  result: AIJudgementResult | null;
  error: Error | null;
  isConfigured: boolean;
  judge: (userAnswer: string, flashcard: Flashcard) => Promise<void>;
  reset: () => void;
}

const useAnswerJudgement = (): UseAnswerJudgementResult => {
  const [status, setStatus] = useState<AIJudgementStatus>("idle");
  const [result, setResult] = useState<AIJudgementResult | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const requestVersion = useRef(0);
  useEffect(
    () => () => {
      requestVersion.current++;
    },
    []
  );

  const {
    provider,
    model,
    thinkingLevel: flashcardThinkingLevel,
  } = useLLMConfig("flashcardGeneration");
  const isConfigured = !!(provider && model);

  const judge = useMemoizedFn(async (userAnswer: string, flashcard: Flashcard) => {
    const version = ++requestVersion.current;
    setError(null);
    setResult(null);
    if (!provider || !model) {
      setError(
        Object.assign(new Error("请先在设置中配置闪卡模型"), {
          code: "ANSWER_JUDGEMENT_MODEL_MISSING",
        })
      );
      setStatus("error");
      return;
    }

    setStatus("loading");

    const judgementId = crypto.randomUUID();
    let stage: "request" | "response" | "parse" = "request";
    let stopReason: string | null = null;
    let aborted = false;
    let responseLength = 0;

    try {
      // Extract question text
      const question = extractPlainText(flashcard.prompt);

      // Reference answer
      const referenceAnswer = flashcard.data.answer || "未设置参考答案";

      // Reference material (if any)
      let referenceMaterial = "";
      if (flashcard.referenceSummary) {
        referenceMaterial = flashcard.referenceSummary;
      } else if (flashcard.references && flashcard.references.length > 0) {
        // Extract content from references
        referenceMaterial = flashcard.references
          .flatMap(ref => (ref.content ? [extractPlainText(ref.content.content)] : []))
          .join("\n\n---\n\n");
      }

      const messages: RequestMessage[] = [
        {
          role: Role.System,
          content: ANSWER_JUDGEMENT_SYSTEM_PROMPT,
        },
        {
          role: Role.User,
          content: buildAnswerJudgementUserPrompt(
            question,
            userAnswer,
            referenceAnswer,
            referenceMaterial || undefined
          ),
        },
      ];

      const outcome = await piCompleteChat({
        provider,
        model,
        ...(flashcardThinkingLevel ? { thinking: flashcardThinkingLevel } : {}),
        messages,
        source: { feature: "flashcardGeneration" },
      });
      if (version !== requestVersion.current) return;

      stage = "response";
      stopReason = outcome.message?.stopReason ?? null;
      aborted = outcome.aborted;
      responseLength = outcome.text.length;
      if (aborted || stopReason === "aborted") {
        throw Object.assign(new Error("AI 评判已中断"), {
          code: "ANSWER_JUDGEMENT_ABORTED",
        });
      }
      if (!outcome.ok) {
        throw outcome.error
          ? new Error(outcome.error)
          : Object.assign(new Error("AI 评判失败"), { code: "ANSWER_JUDGEMENT_FAILED" });
      }
      if (!outcome.message || stopReason === "length") {
        throw Object.assign(new Error("AI 评判未完整返回结果"), {
          code: "ANSWER_JUDGEMENT_INCOMPLETE",
        });
      }
      if (stopReason !== "stop") throw new AnswerJudgementResponseError("result");
      const response = outcome.text;

      if (!response.trim()) {
        throw Object.assign(new Error("AI 返回空响应"), { code: "ANSWER_JUDGEMENT_EMPTY" });
      }

      stage = "parse";
      const judgementResult = parseAnswerJudgementResponse(response);
      setResult(judgementResult);
      setStatus("success");
    } catch (err) {
      if (version !== requestVersion.current) return;
      const failure =
        err instanceof Error
          ? err
          : Object.assign(new Error("AI 评判失败"), { code: "ANSWER_JUDGEMENT_FAILED" });
      setError(failure);
      setResult(null);
      setStatus("error");
      console.warn("[answer-judgement] AI 评判失败", {
        judgementId,
        cardId: flashcard.id,
        providerId: provider.id,
        modelId: model.id,
        stage,
        stopReason,
        aborted,
        responseLength,
        errorCode: "code" in failure ? failure.code : "ANSWER_JUDGEMENT_FAILED",
        ...(failure instanceof AnswerJudgementResponseError
          ? { reason: failure.reason, position: failure.position }
          : {}),
      });
    }
  });

  const reset = useCallback(() => {
    requestVersion.current++;
    setStatus("idle");
    setResult(null);
    setError(null);
  }, []);

  return {
    status,
    result,
    error,
    isConfigured,
    judge,
    reset,
  };
};

export default useAnswerJudgement;
