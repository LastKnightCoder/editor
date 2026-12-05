import {
  notebookTranslator,
  notebookNumber,
  useNotebookI18n,
  notebookError,
} from "@/features/vibe-learning/i18n";
import { memo, useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import {
  BookOpen,
  CheckCircle2,
  XCircle,
  Circle,
  Check,
  X,
  ChevronLeft,
  ChevronRight,
  Layers,
  Sparkles,
  Trophy,
  Clock,
  Target,
} from "lucide-react";
import { useMemoizedFn } from "ahooks";
import {
  Button,
  Dialog,
  DialogBody,
  Popover,
  Spinner,
  Textarea,
  Tooltip,
  cn,
  toast,
  useRetainedValue,
} from "@tau/ui";

import { listFlashcardDecks, listFlashcards } from "@/commands/flashcard";
import { bindDatabaseCommands } from "@/services/command-context";
import { openPage } from "@/services/page-navigation";
import { useQuizItems } from "../../../../quizQueries";
import { useQuizSession } from "../../../../hooks/useQuizSession";
import { ErrorState } from "@/components/ErrorState";
import useTheme from "@/hooks/useTheme";
import type { FlashcardDeck, VLQuizSet, VLQuizItem, QuizAnswerRecord, VLQuizRecord } from "@/types";
import type { VLResource } from "@/types/vibe-learning";
import type { FlashcardBlankElement } from "@/editor-extensions/flashcard-blank/types";
import RichTextRenderer from "@/features/vibe-learning/components/quiz/RichTextRenderer";
import ClozeReviewRenderer from "@/features/vibe-learning/components/quiz/ClozeReviewRenderer";
import { formatVLCitationLocation, type VLCitationTarget } from "@/utils/vlCitation";
import type { NotebookChatQuote } from "../../ChatPanel";
import {
  buildQuizAskAiQuote,
  formatQuizAnswerSummary,
  formatQuizPromptPlainText,
  type SuspendedQuizInfo,
} from "./quizCitations";
import { findMatchingDeckByName, importQuizItemsToFlashcardDeck } from "./quizToFlashcards";
const t = notebookTranslator.t;

interface QuizTestModalProps {
  open: boolean;
  /** 挂起为顶部恢复条时隐藏弹窗但保留作答进度与会话 */
  suspended?: boolean;
  quizSet: VLQuizSet | null;
  projectId?: number;
  mainDbName?: string;
  notebookTitle?: string;
  resources?: VLResource[];
  onClose: () => void;
  onSuspend?: (info: SuspendedQuizInfo) => void;
  onLocateCitation?: (target: VLCitationTarget) => void;
  onAskAi?: (quote: NotebookChatQuote) => void;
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
  const {
    open,
    suspended = false,
    quizSet: requestedQuizSet,
    projectId,
    mainDbName,
    notebookTitle,
    resources = [],
    onClose,
    onSuspend,
    onLocateCitation,
    onAskAi,
  } = props;
  const visible = open && !suspended;
  const wasVisibleRef = useRef(visible);
  const quizSet = useRetainedValue(requestedQuizSet);
  const itemsQuery = useQuizItems(quizSet?.id, open);
  const { isDark } = useTheme();
  const resourceMap = useMemo(() => new Map(resources.map(r => [r.id, r])), [resources]);
  const [reviewFilter, setReviewFilter] = useState<"wrong" | "all">("wrong");
  const [deckPopoverOpen, setDeckPopoverOpen] = useState(false);
  const [decks, setDecks] = useState<FlashcardDeck[]>([]);
  const [decksLoaded, setDecksLoaded] = useState(false);
  const [selectedDeckValue, setSelectedDeckValue] = useState<string>("create");
  const [importedIdsByDeck, setImportedIdsByDeck] = useState<Record<string, Set<number>>>({});
  const deckWriteVersions = useRef(new Map<string, number>());
  const deckListSeqRef = useRef(0);
  const importLockRef = useRef<object | null>(null);
  const scopeKey = JSON.stringify([mainDbName, quizSet?.id]);
  const activeScopeRef = useRef<string | null>(scopeKey);
  const selectedDeckKey = JSON.stringify([mainDbName, selectedDeckValue]);
  const deckImportedIds = importedIdsByDeck[selectedDeckKey] ?? new Set<number>();
  const [importingFlashcards, setImportingFlashcards] = useState(false);
  const [importingItemId, setImportingItemId] = useState<number | null>(null);
  const defaultDeckName = (notebookTitle || quizSet?.name || t("kind.quiz")).trim();

  useLayoutEffect(() => {
    activeScopeRef.current = scopeKey;
    importLockRef.current = null;
    setImportingFlashcards(false);
    setImportingItemId(null);
    return () => {
      activeScopeRef.current = null;
    };
  }, [scopeKey]);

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
      setReviewFilter("wrong");
    } else if (!wasVisibleRef.current) {
      cancelTest();
    }
  }, [open, quizSet?.id, cancelTest]);

  useEffect(() => {
    wasVisibleRef.current = visible;
  }, [visible]);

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
      setReviewFilter(record.correctCount < record.totalCount ? "wrong" : "all");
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
    // 挂起态关闭弹窗时保留作答会话，仅在真正结束测验（open=false）时清理
    if (!open) {
      cancelTest();
    }
  });

  const suspendForInteraction = useMemoizedFn(() => {
    if (!quizSet || !progress) return;
    onSuspend?.({
      quizSetId: quizSet.id,
      quizSetName: quizSet.name,
      current: progress.current,
      total: progress.total,
      step,
    });
  });

  const handleLocateCitation = useMemoizedFn((target: VLCitationTarget) => {
    if (!onLocateCitation) return;
    suspendForInteraction();
    onLocateCitation(target);
  });

  const handleAskAiForItem = useMemoizedFn((item: VLQuizItem, questionIndex: number) => {
    if (!onAskAi || !quizSet) return;
    const pending = pendingSelfAssess[item.id];
    const userAnswer =
      testSession?.answers[item.id]?.userAnswer ??
      (pending?.version === testSession?.version ? pending?.answer : undefined);
    const quote = buildQuizAskAiQuote({
      quizSetName: quizSet.name,
      questionIndex,
      item,
      userAnswer,
      resources,
      labels: {
        trueLabel: t("quiz.true"),
        falseLabel: t("quiz.false"),
        unansweredLabel: t("quiz.unanswered"),
      },
    });
    suspendForInteraction();
    onAskAi(quote);
  });

  // 交卷进入结果页或打开牌组选择器时拉取牌组列表，用于按「牌组 + 测验题 ID」去重展示
  const loadDecks = useMemoizedFn(async (): Promise<FlashcardDeck[]> => {
    const scope = mainDbName ? { databaseName: mainDbName } : undefined;
    const listDecks = scope
      ? bindDatabaseCommands({ listFlashcardDecks }, scope).listFlashcardDecks
      : listFlashcardDecks;
    return listDecks();
  });

  useEffect(() => {
    if (!visible || step !== "result") {
      setDeckPopoverOpen(false);
      return;
    }
    let cancelled = false;
    const seq = ++deckListSeqRef.current;
    void loadDecks()
      .then(loaded => {
        if (cancelled || seq !== deckListSeqRef.current) return;
        setDecks(loaded);
        setDecksLoaded(true);
        const matched = findMatchingDeckByName(loaded, defaultDeckName);
        setSelectedDeckValue(prev => {
          if (prev !== "create" && loaded.some(d => String(d.id) === prev)) return prev;
          return matched ? String(matched.id) : "create";
        });
      })
      .catch(error => {
        if (!cancelled) console.warn("[Quiz] 加载闪卡牌组失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, step, loadDecks, mainDbName, defaultDeckName]);

  useEffect(() => {
    if (!visible || step !== "result") return;
    const numericDeckId = selectedDeckValue === "create" ? null : Number(selectedDeckValue);
    if (!numericDeckId || !Number.isFinite(numericDeckId)) {
      return;
    }
    let cancelled = false;
    const key = JSON.stringify([mainDbName, String(numericDeckId)]);
    const version = deckWriteVersions.current.get(key) ?? 0;
    const scope = mainDbName ? { databaseName: mainDbName } : undefined;
    const listCards = scope
      ? bindDatabaseCommands({ listFlashcards }, scope).listFlashcards
      : listFlashcards;
    void listCards({ deckId: numericDeckId })
      .then(cards => {
        if (cancelled || version !== (deckWriteVersions.current.get(key) ?? 0)) return;
        const ids = new Set<number>();
        for (const card of cards) {
          if (typeof card.data?.sourceQuizItemId === "number") {
            ids.add(card.data.sourceQuizItemId);
          }
        }
        setImportedIdsByDeck(prev => ({ ...prev, [key]: ids }));
      })
      .catch(error => {
        if (!cancelled) console.warn("[Quiz] 加载牌组已有卡片失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, step, selectedDeckValue, mainDbName]);

  const handleImportItemsToFlashcards = useMemoizedFn(
    async (items: VLQuizItem[], singleItemId?: number) => {
      if (items.length === 0 || importLockRef.current) return;
      const operation = {};
      importLockRef.current = operation;
      const requestedDeckValue = selectedDeckValue;
      setImportingFlashcards(true);
      if (singleItemId !== undefined) setImportingItemId(singleItemId);
      try {
        const availableDecks = decksLoaded ? decks : await loadDecks();
        if (activeScopeRef.current !== scopeKey) return;
        const existingDeck =
          selectedDeckValue !== "create"
            ? availableDecks.find(d => String(d.id) === selectedDeckValue)
            : findMatchingDeckByName(availableDecks, defaultDeckName);
        if (selectedDeckValue !== "create" && !existingDeck)
          throw new Error("目标牌组不存在，请重新选择");
        const targetDeck = existingDeck
          ? { kind: "existing" as const, deck: existingDeck }
          : { kind: "create" as const, name: defaultDeckName };

        const result = await importQuizItemsToFlashcardDeck({
          items,
          targetDeck,
          context: {
            databaseName: mainDbName,
            projectId: projectId ?? quizSet?.projectId,
            resources,
          },
        });

        if (activeScopeRef.current !== scopeKey) return;
        deckListSeqRef.current += 1;
        setDecks(prev => {
          const merged = new Map([...availableDecks, ...prev].map(deck => [deck.id, deck]));
          merged.set(result.deck.id, result.deck);
          return [...merged.values()];
        });
        setDecksLoaded(true);
        setSelectedDeckValue(prev => (prev === requestedDeckValue ? String(result.deck.id) : prev));
        const key = JSON.stringify([mainDbName, String(result.deck.id)]);
        deckWriteVersions.current.set(key, (deckWriteVersions.current.get(key) ?? 0) + 1);
        setImportedIdsByDeck(prev => ({
          ...prev,
          [key]: new Set([...(prev[key] ?? []), ...items.map(item => item.id)]),
        }));
        setDeckPopoverOpen(false);

        if (result.importedIds.length === 0) {
          toast.info(t("quiz.flashcardAllSkipped", { deck: result.deck.name }));
        } else {
          toast.success(
            result.skippedCount > 0
              ? t("quiz.flashcardImportedWithSkipped", {
                  imported: notebookNumber(result.importedIds.length),
                  skipped: notebookNumber(result.skippedCount),
                  deck: result.deck.name,
                })
              : t("quiz.flashcardImported", {
                  imported: notebookNumber(result.importedIds.length),
                  deck: result.deck.name,
                }),
            {
              action: {
                label: t("quiz.flashcardOpenReview"),
                onClick: () => {
                  handleClose();
                  openPage("flashcards");
                },
              },
            }
          );
        }
      } catch (error) {
        console.error("Failed to import quiz items to flashcards:", error);
        if (activeScopeRef.current === scopeKey) toast.error(t("quiz.flashcardImportFailed"));
      } finally {
        if (importLockRef.current === operation) {
          importLockRef.current = null;
          setImportingFlashcards(false);
          setImportingItemId(null);
        }
      }
    }
  );

  const renderCitationActions = (
    item: VLQuizItem,
    questionIndex: number,
    options?: { showFlashcardAction?: boolean }
  ) => {
    const citations = item.data.citations ?? [];
    const hasLocate = Boolean(onLocateCitation && citations.length > 0);
    const hasAskAi = Boolean(onAskAi);
    const showFlashcard = Boolean(options?.showFlashcardAction);
    const alreadyInDeck = deckImportedIds.has(item.id);
    if (citations.length === 0 && !hasAskAi && !showFlashcard) return null;

    return (
      <div className="border-line-2 mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {citations.length > 0 && (
            <span className="text-ink-3 text-tau-micro mr-0.5 shrink-0">{t("quiz.source")}</span>
          )}
          {citations.map((citation, idx) => {
            const resource = resourceMap.get(citation.resourceId);
            const locationText = formatVLCitationLocation(citation);
            const shortName = resource?.name.replace(/\.[^.]+$/, "");
            const badgeText = shortName
              ? locationText
                ? `${shortName.slice(0, 10)}${shortName.length > 10 ? "…" : ""} · ${locationText}`
                : `${shortName.slice(0, 12)}${shortName.length > 12 ? "…" : ""}`
              : citation.label ||
                (locationText
                  ? `#${citation.resourceId} · ${locationText}`
                  : `#${citation.resourceId}`);
            const preview =
              citation.previewText && citation.previewText !== citation.label
                ? citation.previewText
                : undefined;

            return (
              <Tooltip
                key={`${citation.resourceId}-${citation.startLine ?? citation.timeMs ?? idx}`}
                placement="top"
                delay={200}
                content={
                  <span className="block max-w-[280px]">
                    <span className="mb-0.5 flex items-baseline justify-between gap-2 font-medium">
                      <span className="truncate">
                        {resource?.name || citation.label || t("citation.missing")}
                      </span>
                      {locationText && (
                        <span className="font-mono text-[11px] tabular-nums opacity-75">
                          {locationText}
                        </span>
                      )}
                    </span>
                    {preview && <span className="line-clamp-3 block opacity-85">{preview}</span>}
                    <span className="mt-1 block text-[11px] opacity-65">{t("citation.jump")}</span>
                  </span>
                }
              >
                <button
                  type="button"
                  onClick={() => handleLocateCitation(citation)}
                  className="bg-accent-soft text-accent-text hover:bg-selected rounded-tau-sm text-tau-tiny ease-tau-out inline-flex cursor-pointer items-center px-1.5 py-0.5 leading-none font-medium tabular-nums transition-colors duration-[140ms]"
                >
                  {badgeText}
                </button>
              </Tooltip>
            );
          })}
        </div>

        {(hasLocate || hasAskAi || showFlashcard) && (
          <div className="flex shrink-0 items-center gap-1">
            {hasLocate && citations[0] && (
              <button
                type="button"
                onClick={() => handleLocateCitation(citations[0])}
                className="text-tau-micro text-accent-text hover:bg-accent-soft rounded-tau-sm ease-tau-out inline-flex h-6 cursor-pointer items-center gap-1 px-2 font-medium transition-colors duration-[140ms]"
              >
                <BookOpen className="size-3" strokeWidth={1.75} />
                {t("quiz.locateSource")}
              </button>
            )}
            {hasAskAi && (
              <button
                type="button"
                onClick={() => handleAskAiForItem(item, questionIndex)}
                className="text-tau-micro text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm ease-tau-out inline-flex h-6 cursor-pointer items-center gap-1 px-2 font-medium transition-colors duration-[140ms]"
              >
                <Sparkles className="size-3" strokeWidth={1.75} />
                {t("quiz.askAi")}
              </button>
            )}
            {showFlashcard &&
              (alreadyInDeck ? (
                <span className="bg-ok-soft text-ok text-tau-tiny inline-flex h-6 items-center gap-1 rounded-[6px] px-2 font-medium">
                  <Check className="size-3" strokeWidth={2.2} />
                  {t("quiz.flashcardAdded")}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={importingFlashcards}
                  onClick={() => void handleImportItemsToFlashcards([item], item.id)}
                  className="text-tau-micro border-line-1 text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm ease-tau-out inline-flex h-6 cursor-pointer items-center gap-1 border px-2 font-medium transition-colors duration-[140ms] disabled:opacity-60"
                >
                  <Layers className="size-3" strokeWidth={1.75} />
                  {importingItemId === item.id
                    ? t("quiz.flashcardImporting")
                    : t("quiz.flashcardAddSingle")}
                </button>
              ))}
          </div>
        )}
      </div>
    );
  };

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
          {renderCitationActions(currentItem, testSession?.currentIndex ?? 0)}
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
        {renderCitationActions(currentItem, testSession?.currentIndex ?? 0)}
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

        {/* 错题与逐题复盘 */}
        {testSession &&
          testSession.items.length > 0 &&
          (() => {
            const allEntries = testSession.items.map((item, idx) => ({
              item,
              idx,
              answer: testSession.answers[item.id],
              isCorrect: Boolean(testSession.answers[item.id]?.isCorrect),
            }));
            const wrongEntries = allEntries.filter(entry => !entry.isCorrect);
            const wrongItems = wrongEntries.map(entry => entry.item);
            const pendingWrongCount = wrongItems.filter(
              item => !deckImportedIds.has(item.id)
            ).length;
            const skippedWrongCount = wrongItems.length - pendingWrongCount;
            const hasMatchingNotebookDeck = Boolean(findMatchingDeckByName(decks, defaultDeckName));
            const visibleEntries = reviewFilter === "wrong" ? wrongEntries : allEntries;

            return (
              <div className="mt-6 w-full text-left">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <h4 className="text-ink-1 text-tau-body m-0 font-semibold">
                      {t("quiz.reviewTitle")}
                    </h4>
                    <div className="border-line-1 bg-hover/40 inline-flex items-center rounded-full border p-0.5">
                      <button
                        type="button"
                        onClick={() => setReviewFilter("wrong")}
                        className={cn(
                          "text-tau-micro cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors",
                          reviewFilter === "wrong"
                            ? "bg-surface text-ink-1 shadow-xs"
                            : "text-ink-3 hover:text-ink-2"
                        )}
                      >
                        {t("quiz.reviewWrongOnly", { count: notebookNumber(wrongEntries.length) })}
                      </button>
                      <button
                        type="button"
                        onClick={() => setReviewFilter("all")}
                        className={cn(
                          "text-tau-micro cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors",
                          reviewFilter === "all"
                            ? "bg-surface text-ink-1 shadow-xs"
                            : "text-ink-3 hover:text-ink-2"
                        )}
                      >
                        {t("quiz.reviewAll", { count: notebookNumber(allEntries.length) })}
                      </button>
                    </div>
                  </div>

                  {wrongItems.length > 0 && (
                    <Popover
                      open={deckPopoverOpen}
                      onOpenChange={setDeckPopoverOpen}
                      placement="bottom-end"
                      arrow={false}
                      trigger={
                        <button
                          type="button"
                          className={cn(
                            "ease-tau-out text-tau-sm inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 font-medium transition-colors duration-[140ms]",
                            pendingWrongCount === 0
                              ? "bg-ok-soft text-ok"
                              : "bg-accent text-ink-inverse hover:bg-accent-hover"
                          )}
                        >
                          {pendingWrongCount === 0 ? (
                            <Check className="size-3.5" strokeWidth={2.2} />
                          ) : (
                            <Layers className="size-3.5" strokeWidth={1.75} />
                          )}
                          <span>
                            {pendingWrongCount === 0
                              ? t("quiz.flashcardAllWrongAdded")
                              : t("quiz.flashcardImportWrong", {
                                  count: notebookNumber(pendingWrongCount),
                                })}
                          </span>
                        </button>
                      }
                    >
                      <div className="flex w-[288px] flex-col gap-2.5 p-3">
                        <div className="text-tau-sm text-ink-1 font-semibold">
                          {t("quiz.flashcardDeckTitle")}
                        </div>
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor="vl-quiz-flashcard-deck"
                            className="text-tau-micro text-ink-3"
                          >
                            {t("quiz.flashcardDeckLabel")}
                          </label>
                          <select
                            id="vl-quiz-flashcard-deck"
                            value={selectedDeckValue}
                            onChange={event => setSelectedDeckValue(event.target.value)}
                            className="border-line-1 bg-surface text-ink-1 text-tau-sm h-8 w-full rounded-[8px] border px-2.5 outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
                          >
                            {!hasMatchingNotebookDeck && (
                              <option value="create">
                                {t("quiz.flashcardCreateDeckOption", { name: defaultDeckName })}
                              </option>
                            )}
                            {decks.map(deck => (
                              <option key={deck.id} value={String(deck.id)}>
                                {deck.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <p className="text-tau-micro text-ink-2 m-0 leading-relaxed">
                          {pendingWrongCount === 0
                            ? t("quiz.flashcardDedupAllDone", {
                                count: notebookNumber(wrongItems.length),
                              })
                            : skippedWrongCount > 0
                              ? t("quiz.flashcardDedupPartial", {
                                  pending: notebookNumber(pendingWrongCount),
                                  skipped: notebookNumber(skippedWrongCount),
                                })
                              : t("quiz.flashcardDedupReady", {
                                  pending: notebookNumber(pendingWrongCount),
                                })}
                        </p>
                        <div className="border-line-2 flex items-center justify-end gap-1.5 border-t pt-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setDeckPopoverOpen(false)}
                          >
                            {t("common.cancel")}
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={importingFlashcards}
                            disabled={pendingWrongCount === 0}
                            onClick={() => void handleImportItemsToFlashcards(wrongItems)}
                          >
                            {t("quiz.flashcardConfirmImport")}
                          </Button>
                        </div>
                      </div>
                    </Popover>
                  )}
                </div>

                {visibleEntries.length === 0 ? (
                  <p className="border-line-1 bg-hover/40 text-ink-2 text-tau-meta rounded-tau-md m-0 border px-4 py-4 text-center">
                    {t("quiz.reviewNoWrong")}
                  </p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {visibleEntries.map(({ item, idx, answer, isCorrect }) => {
                      const summary = formatQuizAnswerSummary(item, answer?.userAnswer, {
                        trueLabel: t("quiz.true"),
                        falseLabel: t("quiz.false"),
                        unansweredLabel: t("quiz.unanswered"),
                      });
                      const promptText = formatQuizPromptPlainText(item.prompt, true);

                      return (
                        <div
                          key={item.id}
                          className="border-line-1 bg-hover/40 rounded-tau-md border px-3.5 py-3"
                        >
                          <div className="mb-1.5 flex items-start justify-between gap-2">
                            <span className="text-ink-1 text-tau-body leading-snug font-medium">
                              <span className="text-ink-3 mr-1.5 font-mono text-[12px] tabular-nums">
                                #{idx + 1}
                              </span>
                              {promptText}
                            </span>
                            <span
                              className={cn(
                                "text-tau-tiny shrink-0 rounded-full px-2 py-0.5 font-medium",
                                isCorrect ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"
                              )}
                            >
                              {isCorrect
                                ? t("quiz.reviewBadgeCorrect")
                                : t("quiz.reviewBadgeWrong")}
                            </span>
                          </div>
                          <div className="text-tau-meta text-ink-2 flex flex-col gap-1">
                            <div>
                              <span className="text-ink-3">{t("quiz.reviewYourAnswer")}</span>
                              <span className={isCorrect ? "text-ok" : "text-danger"}>
                                {summary.userLabel}
                              </span>
                            </div>
                            {!isCorrect && (
                              <div>
                                <span className="text-ink-3">{t("quiz.reviewCorrectAnswer")}</span>
                                <span className="text-ok">{summary.correctLabel}</span>
                              </div>
                            )}
                            {item.data.explanation && (
                              <p className="text-ink-2 m-0 mt-1 leading-relaxed">
                                {item.data.explanation}
                              </p>
                            )}
                          </div>
                          {renderCitationActions(item, idx, { showFlashcardAction: true })}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
      </div>
    );
  };

  if (!currentItem || !progress) {
    return (
      <Dialog
        open={visible}
        onOpenChange={next => !next && !suspended && handleClose()}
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
      open={visible}
      onOpenChange={next => !next && !suspended && handleClose()}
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
