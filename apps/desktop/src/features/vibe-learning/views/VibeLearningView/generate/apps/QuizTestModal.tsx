import {
  notebookTranslator,
  notebookNumber,
  useNotebookI18n,
  notebookError,
} from "@/features/vibe-learning/i18n";
import { memo, useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  CheckCircle2,
  XCircle,
  Circle,
  Check,
  X,
  ChevronLeft,
  ChevronRight,
  Trophy,
  Clock,
  Target,
} from "lucide-react";
import { useMemoizedFn } from "ahooks";
import {
  Button,
  Dialog,
  DialogBody,
  Spinner,
  Textarea,
  cn,
  toast,
  useRetainedValue,
} from "@tau/ui";

import { useQuizItems } from "../../../../quizQueries";
import { useQuizSession } from "../../../../hooks/useQuizSession";
import { ErrorState } from "@/components/ErrorState";
import useTheme from "@/hooks/useTheme";
import type { VLQuizSet, VLQuizItem, QuizAnswerRecord, VLQuizRecord } from "@/types";
import type { FlashcardBlankElement } from "@/editor-extensions/flashcard-blank/types";
import RichTextRenderer from "@/features/vibe-learning/components/quiz/RichTextRenderer";
import ClozeReviewRenderer from "@/features/vibe-learning/components/quiz/ClozeReviewRenderer";
const t = notebookTranslator.t;

interface QuizTestModalProps {
  open: boolean;
  quizSet: VLQuizSet | null;
  onClose: () => void;
}

type ModalStep = "testing" | "result";
type QuizAnswer = string | string[] | boolean | Record<string, string> | null;

// 从富文本中提取填空元素
const extractBlanksFromContent = (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  richContent: any[]
): FlashcardBlankElement[] => {
  const blanks: FlashcardBlankElement[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const traverse = (node: any) => {
    if (node.type === "flashcard-blank") {
      blanks.push(node as FlashcardBlankElement);
    }
    if (node.children && Array.isArray(node.children)) {
      node.children.forEach(traverse);
    }
  };

  richContent.forEach(node => traverse(node));
  return blanks;
};

// 题型显示名称
const TYPE_LABELS: Record<string, string> = {
  get "single-choice"() {
    return t("quiz.single");
  },
  get "multiple-choice"() {
    return t("quiz.multiple");
  },
  get cloze() {
    return t("quiz.cloze");
  },
  get qa() {
    return t("quiz.qa");
  },
  get boolean() {
    return t("quiz.boolean");
  },
};

// 成绩档位：只用语义色表意
const LEVEL_CONFIG = {
  excellent: {
    text: "text-accent-text",
    ring: "border-accent",
    get label() {
      return t("quiz.excellent");
    },
  },
  good: {
    text: "text-info",
    ring: "border-info",
    get label() {
      return t("quiz.good");
    },
  },
  pass: {
    text: "text-warn",
    ring: "border-warn",
    get label() {
      return t("quiz.pass");
    },
  },
  fail: {
    text: "text-danger",
    ring: "border-danger",
    get label() {
      return t("quiz.fail");
    },
  },
} as const;

/** 答题选项卡片的状态样式：作答中 accent 选中；揭晓后正确 ok、选错 danger、其余淡出 */
function optionTone(showResult: boolean, isSelected: boolean, isCorrect: boolean) {
  if (!showResult) {
    return isSelected
      ? { card: "border-accent bg-accent-soft", icon: "text-accent-text", text: "text-ink-1" }
      : { card: "border-line-1 hover:bg-hover", icon: "text-ink-3", text: "text-ink-1" };
  }
  if (isCorrect) return { card: "border-ok bg-ok-soft", icon: "text-ok", text: "text-ink-1" };
  if (isSelected) {
    return { card: "border-danger bg-danger-soft", icon: "text-danger", text: "text-danger" };
  }
  return { card: "border-line-1 opacity-60", icon: "text-ink-3", text: "text-ink-2" };
}

const QuizTestModal = memo((props: QuizTestModalProps) => {
  useNotebookI18n();
  const { open, quizSet: requestedQuizSet, onClose } = props;
  const quizSet = useRetainedValue(requestedQuizSet);
  const itemsQuery = useQuizItems(quizSet?.id, open);
  const { isDark } = useTheme();

  const {
    testSession,
    startTest,
    submitAnswer,
    nextQuestion,
    prevQuestion,
    finishTest,
    cancelTest,
    getTestProgress,
    submitting: finishing,
  } = useQuizSession();

  // Local state
  const [step, setStep] = useState<ModalStep>("testing");
  const [draftAnswer, setDraftAnswer] = useState<{
    version: number;
    itemId: number;
    value: QuizAnswer;
  } | null>(null);
  /** 问答题点击提交后进入待自评阶段，记录作答文本与耗时，等用户明确判对/判错后再写入成绩 */
  const [pendingSelfAssess, setPendingSelfAssess] = useState<
    Record<number, { version: number; answer: string; duration: number }>
  >({});
  const [quizRecord, setQuizRecord] = useState<VLQuizRecord | null>(null);
  const questionStartedAtRef = useRef<number>(Date.now());

  // 当前题目
  const currentItem = useMemo(() => {
    if (!testSession) return null;
    return testSession.items[testSession.currentIndex];
  }, [testSession]);

  const existingAnswer = currentItem ? testSession?.answers[currentItem.id] : undefined;
  const pendingQa =
    currentItem && testSession && pendingSelfAssess[currentItem.id]?.version === testSession.version
      ? pendingSelfAssess[currentItem.id]
      : undefined;
  const showAnswer = !!existingAnswer || !!pendingQa;
  // 切题首帧只读取当前题与当前会话的答案，避免上一题的数据结构进入新题渲染。
  const currentAnswer: QuizAnswer = existingAnswer
    ? (existingAnswer.userAnswer as QuizAnswer)
    : pendingQa
      ? pendingQa.answer
      : draftAnswer?.version === testSession?.version && draftAnswer?.itemId === currentItem?.id
        ? (draftAnswer?.value ?? null)
        : null;
  const setCurrentAnswer = useMemoizedFn(
    (value: QuizAnswer | ((previous: QuizAnswer) => QuizAnswer)) => {
      if (!testSession || !currentItem) return;
      setDraftAnswer(previous => ({
        version: testSession.version,
        itemId: currentItem.id,
        value:
          typeof value === "function"
            ? value(
                previous?.version === testSession.version && previous.itemId === currentItem.id
                  ? previous.value
                  : null
              )
            : value,
      }));
    }
  );

  // 进度信息
  const progress = getTestProgress();
  const progressPercent =
    progress && progress.total > 0 ? (progress.current / progress.total) * 100 : 0;

  useEffect(() => {
    if (open) {
      cancelTest();
      setStep("testing");
      setQuizRecord(null);
      setDraftAnswer(null);
      setPendingSelfAssess({});
    }
  }, [open, quizSet?.id, cancelTest]);

  useEffect(() => {
    questionStartedAtRef.current = Date.now();
  }, [testSession?.version, currentItem?.id]);

  useEffect(() => {
    if (
      open &&
      quizSet &&
      !testSession &&
      itemsQuery.isSuccess &&
      !itemsQuery.isFetching &&
      itemsQuery.items.length
    ) {
      startTest(quizSet.projectId, quizSet.id, itemsQuery.items);
    }
  }, [
    open,
    quizSet,
    testSession,
    itemsQuery.isSuccess,
    itemsQuery.isFetching,
    itemsQuery.items,
    startTest,
  ]);

  const checkAnswer = useCallback(
    (item: VLQuizItem, answer: unknown): { isCorrect: boolean; score: number } => {
      const data = item.data;

      switch (item.type) {
        case "single-choice": {
          const correctOption = data.options?.find(opt => opt.isCorrect);
          const isCorrect = answer === correctOption?.id;
          return { isCorrect, score: isCorrect ? 1 : 0 };
        }
        case "multiple-choice": {
          const correctIds = new Set(
            data.options?.filter(opt => opt.isCorrect).map(opt => opt.id) ?? []
          );
          const userIds = new Set(Array.isArray(answer) ? answer : []);
          const isCorrect =
            correctIds.size === userIds.size && [...correctIds].every(id => userIds.has(id));
          return { isCorrect, score: isCorrect ? 1 : 0 };
        }
        case "cloze": {
          const blanks = extractBlanksFromContent(item.prompt);
          const answers =
            answer && typeof answer === "object" && !Array.isArray(answer)
              ? (answer as Record<string, unknown>)
              : {};
          let correctCount = 0;
          blanks.forEach(blank => {
            const value = answers[blank.blankId];
            const userAnswer = typeof value === "string" ? value.trim().toLowerCase() : undefined;
            const correctAnswer = blank.answer.trim().toLowerCase();
            const alternatives = blank.alternativeAnswers?.map(a => a.trim().toLowerCase()) ?? [];
            if (userAnswer === correctAnswer || alternatives.includes(userAnswer ?? "")) {
              correctCount++;
            }
          });
          const isCorrect = correctCount === blanks.length;
          const score = blanks.length > 0 ? correctCount / blanks.length : 0;
          return { isCorrect, score };
        }
        case "qa": {
          return { isCorrect: true, score: 1 };
        }
        case "boolean": {
          const isCorrect = answer === data.booleanAnswer;
          return { isCorrect, score: isCorrect ? 1 : 0 };
        }
        default:
          return { isCorrect: false, score: 0 };
      }
    },
    []
  );

  // 提交当前答案
  const handleSubmitAnswer = useMemoizedFn(() => {
    if (!currentItem || !testSession || currentAnswer === null || currentAnswer === undefined)
      return;

    const duration = Math.max(0, Math.round((Date.now() - questionStartedAtRef.current) / 1000));

    // 问答题先揭晓参考答案与解析，交由用户自评对错，不再默认判满分
    if (currentItem.type === "qa") {
      setPendingSelfAssess(prev => ({
        ...prev,
        [currentItem.id]: {
          version: testSession.version,
          answer: typeof currentAnswer === "string" ? currentAnswer : "",
          duration,
        },
      }));
      return;
    }

    const { isCorrect, score } = checkAnswer(currentItem, currentAnswer);

    const record: QuizAnswerRecord = {
      itemId: currentItem.id,
      userAnswer: currentAnswer,
      isCorrect,
      score,
      duration,
    };

    submitAnswer(currentItem.id, record);
  });

  // 问答题自评：记录或修改判定结果
  const handleSelfAssess = useMemoizedFn((isCorrect: boolean) => {
    if (!currentItem || currentItem.type !== "qa") return;
    const answer = existingAnswer
      ? existingAnswer.userAnswer
      : (pendingQa?.answer ?? (typeof currentAnswer === "string" ? currentAnswer : ""));
    const duration = existingAnswer?.duration ?? pendingQa?.duration ?? 0;

    submitAnswer(currentItem.id, {
      itemId: currentItem.id,
      userAnswer: answer,
      isCorrect,
      score: isCorrect ? 1 : 0,
      duration,
    });
    setPendingSelfAssess(prev => {
      if (!(currentItem.id in prev)) return prev;
      const next = { ...prev };
      delete next[currentItem.id];
      return next;
    });
  });

  // 下一题
  const handleNext = useMemoizedFn(() => {
    if (!progress) return;
    if (progress.current < progress.total) {
      setDraftAnswer(null);
      nextQuestion();
    }
  });

  // 上一题
  const handlePrev = useMemoizedFn(() => {
    if (!progress) return;
    if (progress.current > 1) {
      setDraftAnswer(null);
      prevQuestion();
    }
  });

  // 完成测验
  const handleFinish = useMemoizedFn(async () => {
    try {
      const record = await finishTest();
      if (!record) return;
      setQuizRecord(record);
      setStep("result");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("quiz.saveFailed"));
    }
  });

  // 关闭弹窗：先通知调用方收起，退场动画结束后再清理测验会话（避免内容在退场中途消失）
  const handleClose = useMemoizedFn(() => {
    onClose();
  });

  const handleAfterClose = useMemoizedFn(() => {
    cancelTest();
  });

  const canSubmitAnswer = useMemo(() => {
    if (showAnswer) return false;
    if (currentAnswer === null || currentAnswer === undefined) return false;
    if (
      currentItem?.type === "multiple-choice" &&
      (!Array.isArray(currentAnswer) || currentAnswer.length === 0)
    )
      return false;
    if (currentItem?.type === "qa" && (typeof currentAnswer !== "string" || !currentAnswer.trim()))
      return false;
    if (currentItem?.type === "cloze") {
      if (typeof currentAnswer !== "object" || Array.isArray(currentAnswer)) return false;
      return Object.values(currentAnswer).some(v => typeof v === "string" && v.trim().length > 0);
    }
    return true;
  }, [showAnswer, currentAnswer, currentItem]);

  const isLastQuestion = progress ? progress.current === progress.total : false;

  const currentAnswerCorrect = useMemo(() => {
    if (!showAnswer || !currentItem) return null;
    const existing = testSession?.answers[currentItem.id];
    return existing?.isCorrect ?? null;
  }, [showAnswer, currentItem, testSession]);

  // 渲染选择题选项
  const renderChoiceOptions = () => {
    if (!currentItem) return null;
    const data = currentItem.data;
    const isMultiple = currentItem.type === "multiple-choice";
    const selectedIds = Array.isArray(currentAnswer) ? currentAnswer : [];

    return (
      <div className="flex flex-col gap-2">
        {(data.options ?? []).map(option => {
          const isSelected = isMultiple
            ? selectedIds.includes(option.id)
            : currentAnswer === option.id;
          const isCorrect = !!option.isCorrect;
          const tone = optionTone(showAnswer, isSelected, isCorrect);
          const Icon = showAnswer
            ? isCorrect
              ? CheckCircle2
              : isSelected
                ? XCircle
                : Circle
            : isSelected
              ? CheckCircle2
              : Circle;

          return (
            <button
              key={option.id}
              type="button"
              disabled={showAnswer}
              onClick={() => {
                if (isMultiple) {
                  setCurrentAnswer(
                    selectedIds.includes(option.id)
                      ? selectedIds.filter(id => id !== option.id)
                      : [...selectedIds, option.id]
                  );
                } else {
                  setCurrentAnswer(option.id);
                }
              }}
              className={cn(
                "rounded-tau-md flex w-full items-start gap-3 border px-4 py-3 text-left",
                "ease-tau-out transition-[background-color,border-color] duration-[140ms]",
                showAnswer ? "cursor-default" : "cursor-pointer",
                tone.card
              )}
            >
              <Icon className={cn("mt-[3px] size-4 shrink-0", tone.icon)} strokeWidth={1.75} />
              <span className={cn("text-tau-body leading-relaxed", tone.text)}>{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  // 渲染判断题
  const renderBooleanOptions = () => {
    if (!currentItem) return null;
    const data = currentItem.data;

    return (
      <div className="grid grid-cols-2 gap-3">
        {[
          { value: true, label: t("quiz.true"), icon: CheckCircle2 },
          { value: false, label: t("quiz.false"), icon: XCircle },
        ].map(option => {
          const isSelected = currentAnswer === option.value;
          const isCorrect = data.booleanAnswer === option.value;
          const tone = optionTone(showAnswer, isSelected, isCorrect);
          const Icon = option.icon;

          return (
            <button
              key={String(option.value)}
              type="button"
              disabled={showAnswer}
              onClick={() => setCurrentAnswer(option.value)}
              className={cn(
                "rounded-tau-md flex flex-col items-center justify-center gap-2 border px-6 py-6",
                "ease-tau-out transition-[background-color,border-color] duration-[140ms]",
                showAnswer ? "cursor-default" : "cursor-pointer",
                tone.card
              )}
            >
              <Icon className={cn("size-6", tone.icon)} strokeWidth={1.75} />
              <span className={cn("text-tau-body font-medium", tone.text)}>{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  // 渲染问答题
  const renderQAInput = () => {
    if (!currentItem) return null;
    const data = currentItem.data;

    return (
      <div className="flex flex-col gap-3">
        <Textarea
          data-autofocus
          disabled={showAnswer}
          value={typeof currentAnswer === "string" ? currentAnswer : ""}
          onChange={e => setCurrentAnswer(e.target.value)}
          placeholder={t("quiz.answerPlaceholder")}
          rows={6}
        />
        {showAnswer && data.answer && (
          <div className="border-line-1 rounded-tau-md border px-4 py-3">
            <p className="text-ok text-tau-meta m-0 mb-1.5 flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="size-3.5" strokeWidth={1.75} />
              {t("quiz.reference")}
            </p>
            <p className="text-ink-2 text-tau-body m-0 leading-relaxed whitespace-pre-wrap">
              {data.answer}
            </p>
          </div>
        )}
      </div>
    );
  };

  // 渲染题目内容
  const renderQuestionContent = () => {
    if (!currentItem) return null;

    switch (currentItem.type) {
      case "single-choice":
      case "multiple-choice":
        return renderChoiceOptions();
      case "boolean":
        return renderBooleanOptions();
      case "qa":
        return renderQAInput();
      case "cloze":
        return null; // 填空题内容已在题干中渲染
      default:
        return <p className="text-ink-2 m-0">{t("quiz.unknown")}</p>;
    }
  };

  // 渲染作答反馈
  const renderFeedback = () => {
    if (!currentItem || !showAnswer) return null;

    if (currentItem.type === "qa") {
      const assessed = currentAnswerCorrect !== null;
      const toneClass = !assessed
        ? "border-line-1 bg-hover/50 border"
        : currentAnswerCorrect
          ? "bg-ok-soft"
          : "bg-warn-soft";
      return (
        <div className={cn("rounded-tau-md px-4 py-3", toneClass)}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p
                className={cn(
                  "text-tau-body m-0 flex items-center gap-1.5 font-medium",
                  !assessed ? "text-ink-1" : currentAnswerCorrect ? "text-ok" : "text-warn"
                )}
              >
                {t("quiz.selfAssess")}
              </p>
              <p className="text-ink-3 text-tau-meta m-0 mt-0.5">{t("quiz.selfAssessHint")}</p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={currentAnswerCorrect === true ? "primary" : "secondary"}
                aria-pressed={currentAnswerCorrect === true}
                icon={Check}
                onClick={() => handleSelfAssess(true)}
              >
                {t("quiz.markCorrect")}
              </Button>
              <Button
                size="sm"
                variant={currentAnswerCorrect === false ? "danger" : "secondary"}
                aria-pressed={currentAnswerCorrect === false}
                icon={X}
                onClick={() => handleSelfAssess(false)}
              >
                {t("quiz.markWrong")}
              </Button>
            </div>
          </div>
          {currentItem.data.explanation && (
            <div className="text-ink-2 text-tau-body mt-2 leading-relaxed">
              <span className="text-ink-3 text-tau-meta mb-0.5 block">{t("quiz.explanation")}</span>
              {currentItem.data.explanation}
            </div>
          )}
        </div>
      );
    }

    if (currentAnswerCorrect === null) return null;
    const positive = currentAnswerCorrect;

    return (
      <div className={cn("rounded-tau-md px-4 py-3", positive ? "bg-ok-soft" : "bg-warn-soft")}>
        <p
          className={cn(
            "text-tau-body m-0 flex items-center gap-1.5 font-medium",
            positive ? "text-ok" : "text-warn"
          )}
        >
          {currentAnswerCorrect ? (
            <>
              <Check className="size-4" strokeWidth={1.75} />
              {t("quiz.answeredCorrect")}
            </>
          ) : (
            <>
              <X className="size-4" strokeWidth={1.75} />
              {t("quiz.answeredWrong")}
            </>
          )}
        </p>
        {currentItem.data.explanation ? (
          <div className="text-ink-2 text-tau-body mt-2 leading-relaxed">
            <span className="text-ink-3 text-tau-meta mb-0.5 block">{t("quiz.explanation")}</span>
            {currentItem.data.explanation}
          </div>
        ) : (
          !currentAnswerCorrect && (
            <p className="text-ink-2 text-tau-meta m-0 mt-1">{t("quiz.noExplanation")}</p>
          )
        )}
      </div>
    );
  };

  // 渲染测验结果
  const renderResult = () => {
    if (!quizRecord) return null;

    const scoreLevel =
      quizRecord.score >= 90
        ? "excellent"
        : quizRecord.score >= 70
          ? "good"
          : quizRecord.score >= 60
            ? "pass"
            : "fail";
    const config = LEVEL_CONFIG[scoreLevel];

    const stats = [
      {
        icon: Target,
        value: `${quizRecord.correctCount}/${quizRecord.totalCount}`,
        label: t("quiz.accuracy"),
      },
      {
        icon: Clock,
        value: `${Math.floor(quizRecord.duration / 60)}:${String(quizRecord.duration % 60).padStart(2, "0")}`,
        label: t("quiz.duration"),
      },
      { icon: Trophy, value: String(quizRecord.totalCount), label: t("quiz.total") },
    ];

    return (
      <div className="flex flex-col items-center py-6">
        {/* 成绩圆环 */}
        <div
          className={cn(
            "flex size-32 flex-col items-center justify-center rounded-full border-[3px]",
            config.ring
          )}
        >
          <span className={cn("text-[40px] font-semibold tabular-nums leading-none", config.text)}>
            {quizRecord.score.toFixed(0)}
          </span>
          <span className="text-ink-3 text-tau-meta mt-1">{t("quiz.points")}</span>
        </div>

        {/* 评语 */}
        <p className={cn("m-0 mt-4 text-[16px] font-semibold", config.text)}>{config.label}</p>

        {/* 统计 */}
        <div className="mt-6 grid w-full max-w-md grid-cols-3 gap-3">
          {stats.map(stat => {
            const Icon = stat.icon;
            return (
              <div
                key={stat.label}
                className="border-line-1 rounded-tau-md flex flex-col items-center border px-3 py-3"
              >
                <Icon className="text-ink-3 mb-1.5 size-4" strokeWidth={1.75} />
                <span className="text-ink-1 text-[15px] font-semibold tabular-nums">
                  {stat.value}
                </span>
                <span className="text-ink-3 text-tau-meta">{stat.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  if (!currentItem || !progress) {
    return (
      <Dialog
        open={open}
        onOpenChange={next => !next && handleClose()}
        onAfterClose={handleAfterClose}
        title={quizSet?.name || t("kind.quiz")}
        width={680}
      >
        <DialogBody>
          {itemsQuery.isError ? (
            <ErrorState
              title={t("quiz.loadFailed")}
              error={notebookError(itemsQuery.error, "quiz.loadFailed")}
              actions={[{ label: t("common.retry"), onClick: () => void itemsQuery.refetch() }]}
            />
          ) : itemsQuery.isSuccess && !itemsQuery.isFetching && !itemsQuery.items.length ? (
            <p className="text-ink-3 text-tau-meta">{t("quiz.empty")}</p>
          ) : (
            <Spinner className="mx-auto my-8 size-5" />
          )}
        </DialogBody>
      </Dialog>
    );
  }

  const testingFooter = (
    <>
      <Button
        variant="ghost"
        size="sm"
        icon={ChevronLeft}
        className="mr-auto"
        disabled={finishing || progress.current <= 1}
        onClick={handlePrev}
      >
        {t("quiz.previous")}
      </Button>
      {!showAnswer ? (
        <Button
          variant="primary"
          size="sm"
          disabled={!canSubmitAnswer}
          onClick={handleSubmitAnswer}
        >
          {t("quiz.submit")}
        </Button>
      ) : isLastQuestion ? (
        <Button
          variant="primary"
          size="sm"
          loading={finishing}
          disabled={!existingAnswer}
          onClick={handleFinish}
        >
          {t("quiz.finish")}
        </Button>
      ) : (
        <Button variant="primary" size="sm" disabled={!existingAnswer} onClick={handleNext}>
          {t("quiz.next")}
          <ChevronRight className="-mr-0.5 size-4" strokeWidth={1.75} />
        </Button>
      )}
    </>
  );

  const resultFooter = (
    <Button variant="primary" size="sm" onClick={handleClose}>
      {t("quiz.finish")}
    </Button>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && handleClose()}
      onAfterClose={handleAfterClose}
      title={quizSet?.name || t("kind.quiz")}
      icon={
        quizSet?.emoji ? (
          <span className="text-[14px] leading-none">{quizSet.emoji}</span>
        ) : undefined
      }
      subtitle={
        step === "testing"
          ? t("quiz.progress", {
              current: notebookNumber(progress.current),
              total: notebookNumber(progress.total),
              type: TYPE_LABELS[currentItem.type] || currentItem.type,
            })
          : t("quiz.result")
      }
      width={680}
      locked={finishing}
      footer={step === "testing" ? testingFooter : resultFooter}
    >
      <DialogBody>
        {step === "testing" && (
          <div className="flex flex-col gap-5 pt-1">
            {/* 进度 */}
            <div className="bg-track h-1 overflow-hidden rounded-full">
              <div
                className="bg-accent ease-tau-out h-full rounded-full transition-[width] duration-[400ms]"
                style={{ width: `${progressPercent}%` }}
              />
            </div>

            {/* 题干 */}
            <div>
              {currentItem.type === "cloze" ? (
                <ClozeReviewRenderer
                  key={`cloze-${currentItem.id}`}
                  richContent={currentItem.prompt}
                  revealed={showAnswer}
                  isDark={isDark}
                  interactive={!showAnswer}
                  values={
                    currentAnswer &&
                    typeof currentAnswer === "object" &&
                    !Array.isArray(currentAnswer)
                      ? (currentAnswer as Record<string, string>)
                      : {}
                  }
                  onBlankChange={(blankId, value) => {
                    setCurrentAnswer(previous => ({
                      ...(previous && typeof previous === "object" && !Array.isArray(previous)
                        ? previous
                        : {}),
                      [blankId]: value,
                    }));
                  }}
                />
              ) : (
                <RichTextRenderer
                  key={`prompt-${currentItem.id}`}
                  content={currentItem.prompt}
                  className="text-ink-1 text-[17px] leading-normal font-medium"
                />
              )}

              {currentItem.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {currentItem.tags.map(tag => (
                    <span
                      key={tag}
                      className="border-line-1 text-ink-2 text-tau-sm rounded-full border px-2 py-0.5"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* 作答区 */}
            {renderQuestionContent()}

            {/* 作答反馈 */}
            {renderFeedback()}
          </div>
        )}

        {step === "result" && renderResult()}
      </DialogBody>
    </Dialog>
  );
});

QuizTestModal.displayName = "QuizTestModal";

export default QuizTestModal;
