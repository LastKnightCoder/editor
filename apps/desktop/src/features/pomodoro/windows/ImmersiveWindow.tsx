import { pomoText, pomoValue, usePomodoroI18n, pomoFormat } from "../i18n";
/**
 * 番茄沉浸窗（全屏置顶，路由 /pomodoro/immersive）：纯黑底 + 大号黑色翻牌时钟（白字），
 * 牌面不跟随主题色（窗口固定深色 token 只供控件与弹出层用）。
 * 除时间外只留上方一行暗色信息：预设名 · 状态。
 * 控件（背景音 / 暂停继续 / 结束 / 退出）随鼠标移动浮出，静止 2.2 秒淡出；暂停、确认、完成时常显。
 * Esc 退出，空格暂停继续。结束后牌面停住、原位显示结果，可再来一个。
 * 循环预设：信息行带轮次刻度；休息时信息行换 ok 绿并多「跳过休息」，停住等确认时控件常显。
 */

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  Coffee,
  Music,
  Pause,
  Play,
  SkipForward,
  Square,
  X,
} from "lucide-react";
import { cn } from "@tau/ui";
import { hidePomodoroImmersiveWindow } from "@/commands/window";
import { cycleView, formatClock, isEarlyStop } from "../model";
import { usePomodoroPresets } from "../queries";
import { pomodoroActions, useLiveTiming } from "../timerStore";
import { FlipClock } from "../components/FlipClock";
import { PresetDot } from "../components/PomodoroBits";
import { RoundTicks } from "../components/CycleBits";
import { SoundPopover } from "../components/SoundPopover";
import { useAuxWindowBoot, useEndResult } from "./useAuxWindow";

const IDLE_MS = 2200;

/** 圆形控件；作为 Popover 触发器时须透传注入的 props 与 ref（React 19 ref 即 prop） */
function RoundButton({
  label,
  primary,
  paused,
  className,
  children,
  ...rest
}: ComponentProps<"button"> & { label: string; primary?: boolean; paused?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cn(
        "grid flex-none place-items-center rounded-full transition-colors duration-150",
        primary
          ? cn(
              "text-ink-inverse size-[max(44px,8vh)]",
              paused ? "bg-warn" : "bg-accent hover:bg-accent-hover"
            )
          : "bg-page/70 text-ink-2 hover:bg-page hover:text-ink-1 size-[max(36px,6.4vh)]",
        className
      )}
    >
      {children}
    </button>
  );
}

function TextButton({
  onClick,
  tone = "neutral",
  children,
}: {
  onClick(): void;
  tone?: "neutral" | "primary" | "rest" | "danger";
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "h-[max(30px,5.4vh)] rounded-[max(9px,1.6vh)] px-[max(14px,2.4vh)] text-[length:max(12px,2vh)] font-medium transition-colors duration-150",
        tone === "primary" && "bg-accent text-ink-inverse hover:bg-accent-hover",
        tone === "rest" && "bg-ok text-ink-inverse",
        tone === "danger" && "bg-danger-soft text-danger",
        tone === "neutral" && "bg-page/70 text-ink-1 hover:bg-page"
      )}
    >
      {children}
    </button>
  );
}

export function ImmersiveWindow() {
  usePomodoroI18n();

  const { dbReady } = useAuxWindowBoot({ forceMode: "dark" });
  const presets = usePomodoroPresets(dbReady);
  const { session, timing } = useLiveTiming();
  const [result, dismissResult] = useEndResult();
  const [confirming, setConfirming] = useState(false);
  const [awake, setAwake] = useState(true);
  const idleTimer = useRef(0);

  const exit = () => {
    dismissResult();
    setConfirming(false);
    void hidePomodoroImmersiveWindow();
  };
  const view = session ? cycleView(session) : null;
  const inFocus = !session?.cycle || (session.cycle.phase === "focus" && !view?.waiting);
  const stop = () => {
    if (inFocus && timing?.willDiscard && !confirming) return setConfirming(true);
    setConfirming(false);
    void pomodoroActions.stop();
  };

  const wake = () => {
    setAwake(true);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setAwake(false), IDLE_MS);
  };
  useEffect(() => {
    wake();
    return () => window.clearTimeout(idleTimer.current);
  }, []);

  // 窗口常驻隐藏复用：Esc 退出、空格暂停继续（弹出的背景音面板自己消费 Esc）
  const exitRef = useRef(exit);
  exitRef.current = exit;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("[data-float-card]")) return;
      if (e.key === "Escape") exitRef.current();
      else if (e.key === " " && !(e.target instanceof Element && e.target.closest("button"))) {
        e.preventDefault();
        void pomodoroActions.toggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const nameOf = (presetId: number) => presets.byId.get(presetId)?.name ?? pomoText("ui.focus2");
  const showConfirm = !!(confirming && inFocus && timing?.willDiscard);
  const paused = !!timing?.paused;
  const pinned = paused || showConfirm || !!result || !session || !!view?.waiting;

  let meta: ReactNode = null;
  let clock = "00:00";
  let controls: ReactNode = null;

  const cycle = session?.cycle;
  const ticks =
    cycle && view && timing ? (
      <span className="text-ink-3 ml-[max(4px,0.8vh)] flex items-center gap-[max(6px,1vh)]">
        <RoundTicks
          rounds={cycle.rounds}
          done={view.done}
          progress={view.resting || view.waiting ? undefined : timing.progress}
          resting={view.resting}
        />
        {view.resting || view.waiting
          ? pomoText("cycle.doneOf", {
              round: pomoValue(view.done),
              rounds: pomoValue(cycle.rounds),
            })
          : pomoText("cycle.roundOf", {
              round: pomoValue(cycle.round),
              rounds: pomoValue(cycle.rounds),
            })}
      </span>
    ) : null;

  if (session && timing && cycle && view?.waiting) {
    const next = cycle.waiting?.next ?? "focus";
    clock = "00:00";
    meta = (
      <>
        <Check className="text-ok size-[max(13px,2.2vh)]" strokeWidth={2.4} />
        <span className="text-ok">
          {cycle.phase === "focus"
            ? pomoText("cycle.roundDone", { round: pomoValue(cycle.round) })
            : pomoText("cycle.breakOver")}
        </span>
        {ticks}
      </>
    );
    controls = (
      <>
        {next !== "focus" && (
          <TextButton onClick={() => void pomodoroActions.skipBreak()}>
            {pomoText("cycle.skipBreak")}
          </TextButton>
        )}
        <TextButton onClick={stop}>{pomoText("ui.end")}</TextButton>
        <TextButton
          tone={next === "focus" ? "primary" : "rest"}
          onClick={() => void pomodoroActions.advance()}
        >
          {next === "focus" ? pomoText("cycle.startFocus") : pomoText("cycle.startBreak")}
        </TextButton>
      </>
    );
  } else if (session && timing) {
    const countdown = timing.remainMs !== undefined;
    const resting = !!view?.resting;
    clock = formatClock(timing.displayMs);
    meta = (
      <>
        {resting ? (
          <Coffee className="text-ok size-[max(13px,2.2vh)]" strokeWidth={1.75} />
        ) : (
          <PresetDot presetId={session.presetId} className="size-[max(7px,1.1vh)]" />
        )}
        <span className={cn(resting && "text-ok")}>
          {resting
            ? cycle?.phase === "long-break"
              ? pomoText("cycle.longBreakTitle")
              : pomoText("cycle.breakTitle")
            : (session.boundTitle ?? nameOf(session.presetId))}
        </span>
        {!resting && session.boundTitle && (
          <span className="text-ink-3">· {nameOf(session.presetId)}</span>
        )}
        <span className={paused ? "text-warn font-medium" : "text-ink-3"}>
          ·{" "}
          {paused
            ? pomoText("state.paused")
            : countdown
              ? pomoText("state.remaining")
              : pomoText("state.elapsed")}
        </span>
        {ticks}
      </>
    );
    controls = showConfirm ? (
      <>
        <span className="text-warn mr-1 flex items-center gap-2 text-[length:max(12px,2vh)]">
          <AlertTriangle className="size-[max(14px,2.2vh)]" strokeWidth={1.75} />
          {pomoText("ui.lessThan5MinutesEndingWillNotSaveA")}
        </span>
        <TextButton onClick={() => setConfirming(false)}>{pomoText("ui.keepFocusing")}</TextButton>
        <TextButton tone="danger" onClick={stop}>
          {pomoText("ui.endAnyway")}
        </TextButton>
      </>
    ) : (
      <>
        <SoundPopover
          placement="top"
          trigger={
            <RoundButton label={pomoText("ui.sound")}>
              <Music className="size-[max(14px,2.4vh)]" strokeWidth={1.75} />
            </RoundButton>
          }
        />
        <RoundButton
          primary
          paused={paused}
          className={cn(!paused && resting && "bg-ok hover:bg-ok")}
          label={paused ? pomoText("ui.resumeSpace") : pomoText("ui.pauseSpace")}
          onClick={() => void pomodoroActions.toggle()}
        >
          {paused ? (
            <Play className="ml-0.5 size-[max(14px,2.4vh)] fill-current" strokeWidth={0} />
          ) : (
            <Pause className="size-[max(14px,2.4vh)] fill-current" strokeWidth={0} />
          )}
        </RoundButton>
        <RoundButton label={pomoText("ui.end")} onClick={stop}>
          <Square className="size-[max(14px,2.4vh)]" strokeWidth={1.75} />
        </RoundButton>
        {resting && (
          <RoundButton
            label={pomoText("cycle.skipBreak")}
            onClick={() => void pomodoroActions.skipBreak()}
          >
            <SkipForward className="size-[max(14px,2.4vh)]" strokeWidth={1.75} />
          </RoundButton>
        )}
        <RoundButton label={pomoText("ui.exitImmersiveModeEsc")} onClick={exit}>
          <X className="size-[max(14px,2.4vh)]" strokeWidth={1.75} />
        </RoundButton>
      </>
    );
  } else if (result?.cycle) {
    clock = formatClock(result.focusMs);
    meta =
      result.cycle.completed > 0 ? (
        <span className="text-ok flex items-center gap-2">
          <Check className="size-[max(13px,2.2vh)]" strokeWidth={2.4} />
          {pomoText("cycle.setDone")}
          <span className="text-ink-3">
            · {pomoText("cycle.setDoneCount", { count: pomoValue(result.cycle.completed) })}
          </span>
        </span>
      ) : (
        <span className="text-warn flex items-center gap-2">
          <AlertTriangle className="size-[max(13px,2.2vh)]" strokeWidth={1.75} />
          {pomoText("ui.lessThan5MinutesThisSessionWasNotRecorded")}
        </span>
      );
    const preset = presets.byId.get(result.presetId);
    controls = (
      <>
        {preset && (
          <TextButton tone="primary" onClick={() => void pomodoroActions.start(preset)}>
            {pomoText("cycle.startAnotherSet")}
          </TextButton>
        )}
        <TextButton onClick={exit}>{pomoText("ui.exitImmersiveMode")}</TextButton>
      </>
    );
  } else if (result) {
    const early = isEarlyStop(result);
    clock = result.saved && result.expectedMs && !early ? "00:00" : formatClock(result.focusMs);
    meta = result.saved ? (
      <span className="text-ok flex items-center gap-2">
        <Check className="size-[max(13px,2.2vh)]" strokeWidth={2.4} />
        {pomoText("feedback.completedNamed", { name: nameOf(result.presetId) })}
        <span className="text-ink-3">
          · {early ? pomoText("ui.endedEarly2") : ""}
          {pomoFormat.durationDetail(result.focusMs)}
        </span>
      </span>
    ) : (
      <span className="text-warn flex items-center gap-2">
        <AlertTriangle className="size-[max(13px,2.2vh)]" strokeWidth={1.75} />
        {pomoText("ui.lessThan5MinutesThisSessionWasNotRecorded")}
      </span>
    );
    const preset = presets.byId.get(result.presetId);
    controls = (
      <>
        {preset && (
          <TextButton tone="primary" onClick={() => void pomodoroActions.start(preset)}>
            {pomoText("ui.startAnother")}
          </TextButton>
        )}
        <TextButton onClick={exit}>{pomoText("ui.exitImmersiveMode")}</TextButton>
      </>
    );
  } else {
    meta = <span className="text-ink-3">{pomoText("ui.noFocusSessionRunning")}</span>;
    controls = <TextButton onClick={exit}>{pomoText("ui.exitImmersiveMode")}</TextButton>;
  }

  return (
    <div
      onMouseMove={wake}
      className={cn(
        "font-tau text-ink-1 relative h-screen w-screen select-none overflow-hidden bg-black antialiased",
        !awake && !pinned && "cursor-none"
      )}
    >
      <span
        className={cn(
          "text-ink-3 absolute right-[4vw] top-[4vh] text-[length:max(11px,1.7vh)] transition-opacity duration-500",
          awake ? "opacity-100" : "opacity-0"
        )}
      >
        <kbd className="bg-page text-ink-2 rounded-[5px] px-1.5 py-0.5 font-mono text-[0.9em]">
          Esc
        </kbd>{" "}
        {pomoText("ui.exit")}
      </span>

      <div className="absolute inset-0 flex items-center justify-center">
        {/* 信息行与牌组左对齐 */}
        <div className="flex flex-col items-stretch [--ch:min(50vh,21vw)]">
          <div className="text-ink-2 mb-[max(16px,4.4vh)] flex items-center gap-[max(8px,1.2vh)] pl-[calc(var(--ch)*0.02)] text-[length:max(12px,2.1vh)] whitespace-nowrap">
            {meta}
          </div>
          <FlipClock time={clock} dimmed={paused} />
        </div>
      </div>

      <div
        className={cn(
          "absolute inset-x-0 bottom-[6vh] flex items-center justify-center gap-[max(10px,1.6vh)] transition-[opacity,transform] duration-500",
          awake || pinned
            ? "translate-y-0 opacity-100"
            : "pointer-events-none translate-y-1.5 opacity-0"
        )}
      >
        {controls}
      </div>
    </div>
  );
}

export default ImmersiveWindow;
