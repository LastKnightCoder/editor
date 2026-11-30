/**
 * 行内续写（行内建议）动态演示：按真实节奏模拟打字 → 停顿 → 光标后浮出灰色候选文字
 * （匹配 packages/editor 的 .ed-inline-suggestion 样式）→ 按 Tab 采纳或按 Esc 忽略继续写。
 * 支持正文与代码块切换，既可自动循环播放，也可暂停后手动点按钮或按键盘 Tab / Esc 体验。
 */
import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { Code2, FileText, Pause, Play, RotateCcw } from "lucide-react";
import { cn } from "@tau/ui";

type Mode = "prose" | "code";
type StepPhase = "typing" | "pausing" | "suggesting" | "action" | "settled";

interface Step {
  prefix: string;
  suggestion: string;
  outcome: "accept" | "dismiss";
  fallback: string;
}

interface Scenario {
  label: string;
  title: string;
  context: string;
  steps: [Step, Step];
}

const SCENARIOS: Record<Mode, Scenario> = {
  prose: {
    label: "正文",
    title: "《深度工作》读书笔记",
    context: "深度工作是在无干扰的状态下专注推进重要工作，把认知能力推到极限。",
    steps: [
      {
        prefix: "频繁切换任务后，即使只花十秒回消息，",
        suggestion: "注意力仍会残留在上一件事上，要花十几分钟才能回到状态。",
        outcome: "accept",
        fallback: "思路也会被打断，后面还要重新找回上下文。",
      },
      {
        prefix: "所以我在每天上午",
        suggestion: "安排四小时不看手机。",
        outcome: "dismiss",
        fallback: "留出两小时关闭通知，只推进一件事。",
      },
    ],
  },
  code: {
    label: "代码块",
    title: "TypeScript · focus.ts",
    context: "interface FocusSession {\n  topic: string;\n  minutes: number;\n}",
    steps: [
      {
        prefix: "function totalMinutes(list: FocusSession[]) {\n  return list.",
        suggestion: "reduce((sum, item) => sum + item.minutes, 0);",
        outcome: "accept",
        fallback: "map(item => item.minutes).reduce((a, b) => a + b, 0);",
      },
      {
        prefix: "\n}\n\nconst dailyGoal = ",
        suggestion: "240;",
        outcome: "dismiss",
        fallback: "120; // 先从每天两小时练起",
      },
    ],
  },
};

const TYPE_MS: Record<Mode, number> = { prose: 72, code: 42 };

export default function InlineSuggestionDemo() {
  const [mode, setMode] = useState<Mode>("prose");
  const [playing, setPlaying] = useState(true);
  const [stepIndex, setStepIndex] = useState<0 | 1>(0);
  const [phase, setPhase] = useState<StepPhase>("typing");
  const [typedChars, setTypedChars] = useState(0);
  const [fallbackChars, setFallbackChars] = useState(0);
  const [committedText, setCommittedText] = useState("");
  const [acceptedChunk, setAcceptedChunk] = useState<string | null>(null);
  const [pressedKey, setPressedKey] = useState<"Tab" | "Esc" | null>(null);
  const [finished, setFinished] = useState(false);

  const scenario = SCENARIOS[mode];
  const step = scenario.steps[stepIndex];

  const reset = useCallback((nextMode?: Mode, keepPlaying = true) => {
    if (nextMode) setMode(nextMode);
    setPlaying(keepPlaying);
    setStepIndex(0);
    setPhase("typing");
    setTypedChars(0);
    setFallbackChars(0);
    setCommittedText("");
    setAcceptedChunk(null);
    setPressedKey(null);
    setFinished(false);
  }, []);

  const acceptSuggestion = useCallback(() => {
    if (phase !== "suggesting") return;
    setPressedKey("Tab");
    setPhase("action");
    setCommittedText(prev => prev + step.prefix);
    setAcceptedChunk(step.suggestion);
    setTypedChars(0);
  }, [phase, step]);

  const dismissSuggestion = useCallback(() => {
    if (phase !== "suggesting") return;
    setPressedKey("Esc");
    setPhase("action");
    setFallbackChars(0);
  }, [phase]);

  // 自动推进动画主循环：打字 → 停顿 450ms → 浮出灰字 → 演示按 Tab 或 Esc → 进入下一句
  useEffect(() => {
    if (!playing) return;

    if (finished) {
      const timer = setTimeout(() => reset(undefined, true), 2600);
      return () => clearTimeout(timer);
    }

    if (phase === "typing") {
      if (typedChars < step.prefix.length) {
        const timer = setTimeout(() => setTypedChars(c => c + 1), TYPE_MS[mode]);
        return () => clearTimeout(timer);
      }
      const timer = setTimeout(() => setPhase("pausing"), 80);
      return () => clearTimeout(timer);
    }

    if (phase === "pausing") {
      const timer = setTimeout(() => setPhase("suggesting"), 480);
      return () => clearTimeout(timer);
    }

    if (phase === "suggesting") {
      const timer = setTimeout(() => {
        if (step.outcome === "accept") acceptSuggestion();
        else dismissSuggestion();
      }, 1850);
      return () => clearTimeout(timer);
    }

    if (phase === "action") {
      if (pressedKey === "Tab") {
        const timer = setTimeout(() => {
          setCommittedText(prev => prev + step.suggestion);
          setAcceptedChunk(null);
          setPressedKey(null);
          setPhase("settled");
        }, 720);
        return () => clearTimeout(timer);
      }
      // Esc 忽略后继续输入自己的文字
      if (fallbackChars < step.fallback.length) {
        const timer = setTimeout(
          () => setFallbackChars(c => c + 1),
          fallbackChars === 0 ? 340 : TYPE_MS[mode]
        );
        return () => clearTimeout(timer);
      }
      const timer = setTimeout(() => {
        setCommittedText(prev => prev + step.prefix + step.fallback);
        setTypedChars(0);
        setFallbackChars(0);
        setPressedKey(null);
        setPhase("settled");
      }, 420);
      return () => clearTimeout(timer);
    }

    if (phase === "settled") {
      const timer = setTimeout(() => {
        if (stepIndex === 0) {
          setStepIndex(1);
          setPhase("typing");
          setTypedChars(0);
          setFallbackChars(0);
        } else {
          setFinished(true);
        }
      }, 520);
      return () => clearTimeout(timer);
    }
  }, [
    playing,
    finished,
    phase,
    typedChars,
    fallbackChars,
    pressedKey,
    step,
    stepIndex,
    mode,
    reset,
    acceptSuggestion,
    dismissSuggestion,
  ]);

  // 暂停状态下用户手动点 Tab / Esc 后，也要把这一步收尾并直接切到下一句候选
  useEffect(() => {
    if (playing || phase !== "action") return;
    const nextStep = scenario.steps[1];
    if (pressedKey === "Tab") {
      const timer = setTimeout(() => {
        setCommittedText(prev => prev + step.suggestion);
        setAcceptedChunk(null);
        setPressedKey(null);
        if (stepIndex === 0) {
          setStepIndex(1);
          setTypedChars(nextStep.prefix.length);
          setPhase("suggesting");
        } else {
          setFinished(true);
          setPhase("settled");
        }
      }, 650);
      return () => clearTimeout(timer);
    }
    if (pressedKey === "Esc") {
      if (fallbackChars < step.fallback.length) {
        const timer = setTimeout(() => setFallbackChars(c => c + 1), TYPE_MS[mode]);
        return () => clearTimeout(timer);
      }
      const timer = setTimeout(() => {
        setCommittedText(prev => prev + step.prefix + step.fallback);
        setFallbackChars(0);
        setPressedKey(null);
        if (stepIndex === 0) {
          setStepIndex(1);
          setTypedChars(nextStep.prefix.length);
          setPhase("suggesting");
        } else {
          setTypedChars(0);
          setFinished(true);
          setPhase("settled");
        }
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [playing, phase, pressedKey, fallbackChars, step, stepIndex, mode, scenario]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (phase !== "suggesting") return;
    if (event.key === "Tab") {
      event.preventDefault();
      acceptSuggestion();
    } else if (event.key === "Escape") {
      event.preventDefault();
      dismissSuggestion();
    }
  };

  const currentTyped =
    phase === "action" && pressedKey === "Tab"
      ? ""
      : phase === "action" && pressedKey === "Esc"
        ? step.prefix + step.fallback.slice(0, fallbackChars)
        : phase === "settled"
          ? ""
          : step.prefix.slice(0, typedChars);

  const showGhost = phase === "suggesting";

  const statusText = finished
    ? "演示完成 · 即将重播"
    : phase === "pausing"
      ? "停顿片刻，准备续写…"
      : showGhost
        ? "出现灰色候选 · 按 Tab 采纳，继续打字或按 Esc 忽略"
        : pressedKey === "Tab"
          ? "已按 Tab 采纳候选（可单独撤销）"
          : pressedKey === "Esc"
            ? "已按 Esc 忽略候选，继续写自己的句子"
            : stepIndex === 0
              ? "正在输入正文…"
              : "继续输入下一句…";

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="border-line-1 bg-surface shadow-card focus:border-accent/60 rounded-[16px] border px-7 pt-5 pb-5 transition-colors outline-none max-sm:px-4"
    >
      <style>
        {`
          @keyframes inline-caret { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
          @keyframes ghost-fade { from { opacity: 0; } to { opacity: 0.48; } }
        `}
      </style>

      {/* 顶栏：正文 / 代码块切换 + 播放控制 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="续写场景"
          className="bg-hover inline-flex rounded-[9px] p-0.5 text-[12.5px]"
        >
          {(
            [
              ["prose", "正文", FileText],
              ["code", "代码块", Code2],
            ] as const
          ).map(([key, label, Icon]) => {
            const active = mode === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => reset(key, true)}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 transition-colors",
                  active
                    ? "bg-surface text-ink-1 shadow-card font-medium"
                    : "text-ink-2 hover:text-ink-1"
                )}
              >
                <Icon className="size-3.5" strokeWidth={1.75} />
                {label}
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (finished) reset(undefined, true);
              else setPlaying(value => !value);
            }}
            className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px]"
          >
            {playing && !finished ? (
              <>
                <Pause className="size-3" strokeWidth={1.75} />
                暂停
              </>
            ) : (
              <>
                <Play className="size-3" strokeWidth={1.75} />
                播放
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => reset(undefined, true)}
            className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 text-[12px]"
          >
            <RotateCcw className="size-3" strokeWidth={1.75} />
            重播
          </button>
        </div>
      </div>

      {/* 编辑画布 */}
      {mode === "prose" ? (
        <div className="min-h-[158px]">
          <h4 className="text-[20px] font-semibold tracking-[-0.01em]">{scenario.title}</h4>
          <p className="text-ink-2 text-tau-body-lg mt-2.5 leading-[1.9]">{scenario.context}</p>
          <p className="text-ink-1 text-tau-body-lg mt-3 leading-[1.9]">
            <span>{committedText}</span>
            {acceptedChunk && (
              <span className="animate-doc-flash rounded-[3px] px-0.5">{acceptedChunk}</span>
            )}
            <span>{currentTyped}</span>
            <span
              aria-hidden="true"
              className="bg-accent mx-[1px] inline-block h-[1.1em] w-[1.8px] translate-y-[2px] [animation:inline-caret_1.05s_steps(1)_infinite] rounded-full align-baseline"
            />
            {showGhost && (
              <span
                aria-label={`行内候选：${step.suggestion}`}
                className="text-ink-1 pointer-events-none [animation:ghost-fade_0.22s_ease-out_both] select-none"
              >
                {step.suggestion}
              </span>
            )}
          </p>
        </div>
      ) : (
        <div className="bg-page border-line-1 min-h-[176px] overflow-hidden rounded-[12px] border">
          <div className="border-line-2 text-ink-3 flex h-8 items-center justify-between border-b px-3.5 text-[11.5px]">
            <span className="font-tau-mono">typescript</span>
            <span>{scenario.title}</span>
          </div>
          <pre className="font-tau-mono text-ink-1 overflow-x-auto px-4 py-3 text-[12.5px] leading-[1.75] whitespace-pre-wrap">
            <span className="text-ink-2">{scenario.context}</span>
            {"\n\n"}
            <span>{committedText}</span>
            {acceptedChunk && (
              <span className="animate-doc-flash rounded-[3px]">{acceptedChunk}</span>
            )}
            <span>{currentTyped}</span>
            <span
              aria-hidden="true"
              className="bg-accent inline-block h-[1.15em] w-[1.8px] translate-y-[2px] [animation:inline-caret_1.05s_steps(1)_infinite] rounded-full align-baseline"
            />
            {showGhost && (
              <span
                aria-label={`行内候选：${step.suggestion}`}
                className="text-ink-1 pointer-events-none [animation:ghost-fade_0.22s_ease-out_both] select-none"
              >
                {step.suggestion}
              </span>
            )}
          </pre>
        </div>
      )}

      {/* 底栏：实时状态 + 可点击的 Tab / Esc 交互按钮 */}
      <div className="border-line-2 mt-4 flex flex-wrap items-center gap-2 border-t pt-3">
        <span className="flex items-center gap-2 text-[12.5px]">
          <i
            className={cn(
              "size-1.5 rounded-full transition-colors",
              showGhost
                ? "bg-accent"
                : pressedKey === "Tab"
                  ? "bg-ok"
                  : phase === "pausing"
                    ? "bg-warn animate-pulse"
                    : "bg-ink-3"
            )}
          />
          <span className="text-ink-2">{statusText}</span>
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            disabled={!showGhost}
            onClick={acceptSuggestion}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] transition-colors",
              pressedKey === "Tab"
                ? "border-ok bg-ok-soft text-ok font-medium"
                : showGhost
                  ? "border-accent bg-accent-soft text-accent-text hover:bg-accent hover:text-ink-inverse cursor-pointer font-medium"
                  : "border-line-1 text-ink-3 opacity-55"
            )}
          >
            <kbd className="font-tau-mono text-[11px]">Tab</kbd>
            采纳
          </button>
          <button
            type="button"
            disabled={!showGhost}
            onClick={dismissSuggestion}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] transition-colors",
              pressedKey === "Esc"
                ? "border-ink-2 bg-hover text-ink-1 font-medium"
                : showGhost
                  ? "border-line-1 text-ink-2 hover:bg-hover hover:text-ink-1 cursor-pointer"
                  : "border-line-1 text-ink-3 opacity-55"
            )}
          >
            <kbd className="font-tau-mono text-[11px]">Esc</kbd>
            忽略
          </button>
        </div>
      </div>
    </div>
  );
}
