/**
 * Notebook 测验窗口，结构摘自 features/vibe-learning/views/VibeLearningView/generate/apps/QuizTestModal.tsx 与 components/quiz/ClozeReviewRenderer。
 * 两态：答题（第 i / n 题 · 题型 + 进度条 + 题目 + 提交后的反馈）与成绩（圆环 + 评语 + 三项统计）。状态由调用方给。
 */
import clsx from "clsx";
import { Check, CheckCircle2, ChevronLeft, ChevronRight, Circle, Clock, Target, Trophy, XCircle } from "lucide-react";
import { Button } from "@tau/ui";
import { DialogFrame, Pressed } from "./Dialog";
import type { QuizQuestion } from "../../mock/notebook";

const TYPE_LABEL: Record<QuizQuestion["type"], string> = { single: "单选题", boolean: "判断题", cloze: "填空题" };

type Tone = { card: string; icon: string; text: string };
const TONE = {
  idle: { card: "border-line-1", icon: "text-ink-3", text: "text-ink-1" },
  picked: { card: "border-accent bg-accent-soft", icon: "text-accent-text", text: "text-ink-1" },
  right: { card: "border-ok bg-ok-soft", icon: "text-ok", text: "text-ink-1" },
  wrong: { card: "border-danger bg-danger-soft", icon: "text-danger", text: "text-danger" },
  rest: { card: "border-line-1 opacity-60", icon: "text-ink-3", text: "text-ink-2" },
} satisfies Record<string, Tone>;

/** 选项的配色：提交前看是否选中，提交后看对错（optionTone） */
function toneOf(index: number, picked: number | undefined, answer: number, submitted: boolean): Tone {
  if (!submitted) return index === picked ? TONE.picked : TONE.idle;
  if (index === answer) return TONE.right;
  if (index === picked) return TONE.wrong;
  return TONE.rest;
}

function OptionIcon({ tone, index, picked, answer, submitted, size }: { tone: Tone; index: number; picked?: number; answer: number; submitted: boolean; size: string }) {
  const Icon = submitted ? (index === answer ? CheckCircle2 : index === picked ? XCircle : Circle) : index === picked ? CheckCircle2 : Circle;
  return <Icon className={clsx(size, "shrink-0", tone.icon)} strokeWidth={1.75} />;
}

function Single({ q, picked, submitted }: { q: Extract<QuizQuestion, { type: "single" }>; picked?: number; submitted: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      {q.options.map((label, i) => {
        const tone = toneOf(i, picked, q.answer, submitted);
        return (
          <span key={label} data-hit={`option:${i}`} className={clsx("rounded-tau-md flex w-full items-start gap-3 border px-4 py-3 text-left", tone.card)}>
            <span className="mt-[3px]">
              <OptionIcon tone={tone} index={i} picked={picked} answer={q.answer} submitted={submitted} size="size-4" />
            </span>
            <span className={clsx("text-tau-body leading-relaxed", tone.text)}>{label}</span>
          </span>
        );
      })}
    </div>
  );
}

function Bool({ q, picked, submitted }: { q: Extract<QuizQuestion, { type: "boolean" }>; picked?: number; submitted: boolean }) {
  // 0 = 正确，1 = 错误
  const answer = q.answer ? 0 : 1;
  return (
    <div className="grid grid-cols-2 gap-3">
      {["正确", "错误"].map((label, i) => {
        const tone = toneOf(i, picked, answer, submitted);
        const Icon = i === 0 ? CheckCircle2 : XCircle;
        return (
          <span key={label} data-hit={`option:${i}`} className={clsx("rounded-tau-md flex flex-col items-center justify-center gap-2 border px-6 py-6", tone.card)}>
            <Icon className={clsx("size-6", tone.icon)} strokeWidth={1.75} />
            <span className={clsx("text-tau-body font-medium", tone.text)}>{label}</span>
          </span>
        );
      })}
    </div>
  );
}

/** 填空：题干里的空是一条下划线输入；typed 是已打出的字，提交后下划线按对错变色 */
function Cloze({ q, typed, caret, submitted }: { q: Extract<QuizQuestion, { type: "cloze" }>; typed: string; caret?: boolean; submitted: boolean }) {
  const right = typed === q.blank;
  const underline = submitted ? (right ? "var(--tau-ok)" : "var(--tau-danger)") : caret ? "var(--tau-accent)" : "#cbd5e1";
  return (
    <p data-hit="cloze" className="text-ink-1 m-0 text-[17px] leading-[1.8] font-medium">
      {q.before}
      <span
        className="mx-[2px] inline-block min-w-[5em] rounded-[2px] px-2 py-[2px] text-center text-[15px] font-normal"
        style={{ borderBottom: `2px solid ${underline}`, background: caret ? "rgba(0,0,0,0.04)" : "rgba(0,0,0,0.02)", color: "#1e293b" }}
      >
        {typed}
        {caret && <span className="bg-ink-1 ml-px inline-block h-[1.05em] w-[1.5px] translate-y-[2px]" />}
      </span>
      {q.after}
    </p>
  );
}

export type QuizAnswering = {
  index: number;
  /** 显示的题号（1 起）；缺省 index + 1。片里从第 3 题快进到第 10 题时用 */
  number?: number;
  /** 选择题选中的选项 */
  picked?: number;
  /** 填空题已打出的字 */
  typed?: string;
  caret?: boolean;
  /** 提交后显示对错与解析 0→1 */
  feedback: number;
  pressed?: "submit" | "next" | "finish";
};

export function QuizDialog({
  title,
  total,
  questions,
  appear,
  answering,
  result,
}: {
  title: string;
  total: number;
  questions: QuizQuestion[];
  appear: number;
  answering?: QuizAnswering;
  /** 成绩页：count 0→1 是分数从 0 数到 score */
  result?: { score: number; correct: number; duration: string; count: number; pressed?: boolean };
}) {
  if (result) {
    const shown = Math.round(result.score * Math.min(1, result.count));
    const level =
      shown >= 90
        ? { text: "text-accent-text", ring: "border-accent", label: "太棒了" }
        : shown >= 70
          ? { text: "text-info", ring: "border-info", label: "做得不错" }
          : shown >= 60
            ? { text: "text-warn", ring: "border-warn", label: "继续加油" }
            : { text: "text-danger", ring: "border-danger", label: "再接再厉" };
    const stats = [
      { icon: Target, value: `${result.correct}/${total}`, label: "正确率" },
      { icon: Clock, value: result.duration, label: "用时" },
      { icon: Trophy, value: String(total), label: "总题数" },
    ];
    return (
      <DialogFrame
        title={title}
        subtitle="测验结果"
        width={680}
        appear={appear}
        footer={
          <span data-hit="quiz-done">
            <Pressed on={!!result.pressed}>
              <Button variant="primary" size="sm">
                完成测验
              </Button>
            </Pressed>
          </span>
        }
      >
        <div className="px-6 pb-5">
          <div className="flex flex-col items-center py-6">
            <div data-hit="score" className={clsx("flex size-32 flex-col items-center justify-center rounded-full border-[3px]", level.ring)}>
              <span className={clsx("text-[40px] leading-none font-semibold tabular-nums", level.text)}>{shown}</span>
              <span className="text-ink-3 text-tau-meta mt-1">分</span>
            </div>
            <p className={clsx("m-0 mt-4 text-[16px] font-semibold", level.text)} style={{ opacity: result.count >= 1 ? 1 : 0 }}>
              {level.label}
            </p>
            <div className="mt-6 grid w-full max-w-md grid-cols-3 gap-3">
              {stats.map(stat => (
                <div key={stat.label} className="border-line-1 rounded-tau-md flex flex-col items-center border px-3 py-3">
                  <stat.icon className="text-ink-3 mb-1.5 size-4" strokeWidth={1.75} />
                  <span className="text-ink-1 text-[15px] font-semibold tabular-nums">{stat.value}</span>
                  <span className="text-ink-3 text-tau-meta">{stat.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </DialogFrame>
    );
  }

  const a = answering ?? { index: 0, feedback: 0 };
  const q = questions[a.index];
  const submitted = a.feedback > 0;
  const number = a.number ?? a.index + 1;
  const last = number === total;
  const right = q.type === "single" ? a.picked === q.answer : q.type === "boolean" ? a.picked === (q.answer ? 0 : 1) : (a.typed ?? "") === q.blank;
  const canSubmit = q.type === "cloze" ? !!a.typed : a.picked !== undefined;
  return (
    <DialogFrame
      title={title}
      subtitle={`第 ${number} / ${total} 题 · ${TYPE_LABEL[q.type]}`}
      width={680}
      appear={appear}
      footer={
        <>
          <span className="mr-auto">
            <Button variant="ghost" size="sm" icon={ChevronLeft} disabled={number === 1}>
              上一题
            </Button>
          </span>
          <span data-hit="quiz-primary">
            {!submitted ? (
              <Pressed on={a.pressed === "submit"}>
                <Button variant="primary" size="sm" disabled={!canSubmit}>
                  提交答案
                </Button>
              </Pressed>
            ) : last ? (
              <Pressed on={a.pressed === "finish"}>
                <Button variant="primary" size="sm">
                  完成测验
                </Button>
              </Pressed>
            ) : (
              <Pressed on={a.pressed === "next"}>
                <Button variant="primary" size="sm">
                  下一题
                  <ChevronRight className="-mr-0.5 size-4" strokeWidth={1.75} />
                </Button>
              </Pressed>
            )}
          </span>
        </>
      }
    >
      <div className="px-6 pt-4 pb-5">
        <div className="flex flex-col gap-5 pt-1">
          <div className="bg-track h-1 overflow-hidden rounded-full">
            <div className="bg-accent h-full rounded-full" style={{ width: `${((number - 1 + (submitted ? 1 : 0)) / total) * 100}%` }} />
          </div>
          {q.type === "cloze" ? (
            <Cloze q={q} typed={a.typed ?? ""} caret={a.caret} submitted={submitted} />
          ) : (
            <>
              <div className="text-ink-1 text-[17px] leading-normal font-medium">{q.prompt}</div>
              {q.type === "single" ? <Single q={q} picked={a.picked} submitted={submitted} /> : <Bool q={q} picked={a.picked} submitted={submitted} />}
            </>
          )}
          {submitted && (
            <div
              data-hit="feedback"
              className={clsx("rounded-tau-md px-4 py-3", right ? "bg-ok-soft" : "bg-warn-soft")}
              style={{ opacity: Math.min(1, a.feedback * 1.6), transform: `translateY(${(1 - Math.min(1, a.feedback)) * 6}px)` }}
            >
              <p className={clsx("text-tau-body m-0 flex items-center gap-1.5 font-medium", right ? "text-ok" : "text-warn")}>
                <Check className="size-4" strokeWidth={1.75} />
                {right ? "回答正确" : "回答错误"}
              </p>
              <div className="text-ink-2 text-tau-body mt-2 leading-relaxed">
                <span className="text-ink-3 text-tau-meta mb-0.5 block">解析</span>
                {q.explanation}
              </div>
            </div>
          )}
        </div>
      </div>
    </DialogFrame>
  );
}
