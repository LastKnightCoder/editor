import useAnswerJudgement from "@/hooks/useAnswerJudgement";
import useLLMConfig from "@/hooks/useLLMConfig";
import { piCompleteChat, type PiChatResult } from "@/services/piLLM";
import type { Flashcard } from "@/types";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JudgementBlock } from "../components/review/JudgementBlock";
import { RatingBar } from "../components/review/RatingBar";
import { useReviewSession } from "../hooks/useReviewSession";
import { flashcardsTranslator } from "../i18n";
import { scheduleSnapshot } from "../model";

vi.mock("@/services/piLLM", () => ({
  piCompleteChat: vi.fn(),
}));
vi.mock("@/page/PageProvider", () => ({ useOverlayDismiss: vi.fn() }));
vi.mock("@/hooks/useLLMConfig", () => ({
  default: vi.fn(() => ({
    provider: {
      id: "p",
      name: "p",
      baseUrl: "",
      apiKey: "",
      api: "openai-completions",
      models: [],
    },
    model: { id: "m", reasoning: false, input: ["text"], contextWindow: 128_000, maxTokens: 8_192 },
  })),
}));

let root: Root;
let host: HTMLDivElement;
let judgement: ReturnType<typeof useAnswerJudgement>;
let session: ReturnType<typeof useReviewSession>;
let warnings: unknown[][];
const card: Flashcard = {
  id: 5,
  deckId: 1,
  type: "qa",
  prompt: [],
  detail: [],
  data: { answer: "参考答案" },
  tags: [],
  difficulty: "standard",
  dueTime: 0,
  lastReviewTime: null,
  reviewCount: 0,
  memoryStability: null,
  memoryDifficulty: null,
  status: "new",
  references: [],
  createTime: 0,
  updateTime: 0,
};
const cards = new Map([[card.id, card]]);
const mutations = {
  submitReview: vi.fn().mockResolvedValue({
    cardId: card.id,
    reviewId: 1,
    previous: scheduleSnapshot(card),
  }),
  undoReview: vi.fn(),
  setSuspended: vi.fn(),
};
function response(text: string, stopReason: "stop" | "length" | "aborted" = "stop"): PiChatResult {
  return {
    ok: true,
    aborted: stopReason === "aborted",
    text,
    reasoning: "",
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      api: "openai-completions",
      provider: "p",
      model: "m",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason,
      timestamp: 0,
    },
  };
}
function Probe() {
  judgement = useAnswerJudgement();
  return null;
}
function ReviewProbe() {
  session = useReviewSession({ queue: [card.id], cardsById: cards, mutations, onExit: vi.fn() });
  if (!session.card || !session.revealed) return null;
  return (
    <>
      <div aria-label="evaluation">
        <JudgementBlock
          judgement={session.judgement}
          answer={session.answer.qa ?? ""}
          card={session.card}
        />
      </div>
      <div aria-label="self-assessment">
        <RatingBar
          card={session.card}
          suggestion={session.suggestion}
          busy={session.busy}
          onRate={rating => void session.rate(rating)}
        />
      </div>
    </>
  );
}
beforeEach(async () => {
  vi.clearAllMocks();
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => warnings.push(args));
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("换卡重置后丢弃上一张迟到的 AI 评判", async () => {
  let finish!: (value: string) => void;
  vi.mocked(piCompleteChat).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = text =>
          resolve({
            ok: true,
            aborted: false,
            text,
            reasoning: "",
            message: null,
          });
      })
  );
  let pending!: Promise<void>;
  await act(async () => {
    pending = judgement.judge("回答", card);
  });
  expect(judgement.status).toBe("loading");
  expect(useLLMConfig).toHaveBeenCalledWith("flashcardGeneration");
  expect(piCompleteChat).toHaveBeenCalledWith(
    expect.objectContaining({ source: { feature: "flashcardGeneration" } })
  );
  await act(async () => judgement.reset());
  await act(async () => {
    finish(JSON.stringify({ score: 10 }));
    await pending;
  });
  expect(judgement.status).toBe("idle");
  expect(judgement.result).toBeNull();
});

it.each([
  ["截断", response('{"score":8}', "length"), "ANSWER_JUDGEMENT_INCOMPLETE"],
  ["取消", response('{"score":8}', "aborted"), "ANSWER_JUDGEMENT_ABORTED"],
  ["缺少最终消息", { ...response('{"score":8}'), message: null }, "ANSWER_JUDGEMENT_INCOMPLETE"],
  ["空响应", response("  \n"), "ANSWER_JUDGEMENT_EMPTY"],
])("%s 时不能把部分结果当成有效评分", async (_name, outcome, code) => {
  vi.mocked(piCompleteChat).mockResolvedValueOnce(outcome);
  await act(async () => judgement.judge("回答", card));
  expect(judgement.status).toBe("error");
  expect(judgement.result).toBeNull();
  expect(judgement.error).toMatchObject({ code });
  expect(warnings[0]?.[1]).toMatchObject({
    stage: "response",
    stopReason: outcome.message?.stopReason ?? null,
    responseLength: outcome.text.length,
    errorCode: code,
  });
});

it("评分 JSON 损坏后保留答案，通过重试按钮重新评分，诊断不包含正文", async () => {
  const answer = '未丢失的回答："全能性"\n路径 C:\\culture';
  const raw = '{"score":8,"comment":"不应写入日志的反馈"全能性""}';
  let finish!: (value: PiChatResult) => void;
  vi.mocked(piCompleteChat)
    .mockResolvedValueOnce(response(raw))
    .mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  await act(async () => root.render(<ReviewProbe />));
  await act(async () => session.submit({ qa: answer }));

  expect(session.answer.qa).toBe(answer);
  expect(session.revealed).toBe(true);
  expect(session.judgement.status).toBe("error");
  expect(session.judgement.result).toBeNull();
  expect(session.suggestion).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).not.toMatch(/SyntaxError|JSON at/);
  expect(warnings[0]?.[1]).toMatchObject({
    judgementId: expect.any(String),
    cardId: card.id,
    providerId: "p",
    modelId: "m",
    stage: "parse",
    stopReason: "stop",
    responseLength: raw.length,
    errorCode: "ANSWER_JUDGEMENT_INVALID_RESPONSE",
    reason: "json",
    position: expect.any(Number),
  });
  expect(JSON.stringify(warnings)).not.toContain(answer);
  expect(JSON.stringify(warnings)).not.toContain("不应写入日志的反馈");

  const retry = host.querySelector<HTMLButtonElement>('[aria-label="evaluation"] button');
  if (!retry) throw new Error("缺少评分重试入口");
  await act(async () => retry.click());
  expect(session.judgement.status).toBe("loading");
  expect(session.answer.qa).toBe(answer);
  await act(async () => finish(response('{"score":8,"comment":"核心正确"}')));
  expect(session.judgement.status).toBe("success");
  expect(session.judgement.result?.score).toBe(8);
  expect(session.answer.qa).toBe(answer);
  expect(mutations.submitReview).not.toHaveBeenCalled();
});

it("AI 评分失败后自评按钮仍可用，用户自行评分后正常推进复习", async () => {
  vi.mocked(piCompleteChat).mockResolvedValueOnce(response('{"score":8,"comment":"未结束'));
  await act(async () => root.render(<ReviewProbe />));
  await act(async () => session.submit({ qa: "我的答案" }));
  expect(session.judgement.status).toBe("error");
  expect(session.answer.qa).toBe("我的答案");
  const rating = Array.from(
    host.querySelectorAll<HTMLButtonElement>('[aria-label="self-assessment"] button')
  ).find(button => button.textContent?.includes(flashcardsTranslator.t("ui.remembered")));
  if (!rating) throw new Error("缺少自评入口");
  expect(rating.disabled).toBe(false);
  await act(async () => rating.click());
  expect(mutations.submitReview).toHaveBeenCalledWith(card, "normal");
  expect(session.history).toEqual([expect.objectContaining({ cardId: card.id, rating: "normal" })]);
  expect(session.card).toBeUndefined();
});
