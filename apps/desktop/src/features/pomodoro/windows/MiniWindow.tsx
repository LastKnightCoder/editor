import { pomoText, pomoValue, usePomodoroI18n, pomoFormat } from "../i18n";
/**
 * 番茄小窗（360×84 无边框置顶窗，路由 /pomodoro/mini）：控制条的缩影
 * （原型 288×68 等比放大 1.25 倍，字号 / 控件一律用字面像素，不随全局字号缩放）。
 * 平时只显示预设名 · 状态、剩余时间、结束时刻与底边进度线；悬停（或暂停时常显）右侧换成
 * 暂停继续 / 结束 / 回到番茄页。不足 5 分钟结束在窗内原位确认；结束后原位显示结果，可再来一个。
 * 循环预设：状态后带轮次刻度，休息时进度线与主控换 ok 绿、悬停多「跳过休息」；停住等确认时原位给下一步按钮。
 * 整个窗体可拖动（app-region-drag），交互件一律 no-drag。
 * 窗口尺寸固定，主窗口的页面缩放会连带放大这里（同 origin），内容层用 CSS zoom 反向抵消。
 */

import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  Coffee,
  Expand,
  Pause,
  Play,
  SkipForward,
  Square,
  X,
} from "lucide-react";
import { cn } from "@tau/ui";
import { platform } from "@/platform";
import { hidePomodoroMiniWindow } from "@/commands/window";
import { requestOpenPageInMainWindow } from "@/services/main-window-requests";
import { cycleView, formatClock, formatHM, isEarlyStop } from "../model";
import { usePomodoroPresets } from "../queries";
import { pomodoroActions, useLiveTiming } from "../timerStore";
import { PresetDot } from "../components/PomodoroBits";
import { RoundTicks } from "../components/CycleBits";
import { useAuxWindowBoot, useCancelPageZoom, useEndResult } from "./useAuxWindow";

const NO_DRAG = "app-region-no-drag";

function MiniButton({
  label,
  onClick,
  primary,
  paused,
  resting,
  children,
}: {
  label: string;
  onClick(): void;
  primary?: boolean;
  paused?: boolean;
  resting?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        NO_DRAG,
        "grid flex-none place-items-center rounded-full transition-colors duration-150",
        primary
          ? cn(
              "text-ink-inverse size-10",
              paused ? "bg-warn" : resting ? "bg-ok" : "bg-accent hover:bg-accent-hover"
            )
          : "text-ink-2 hover:bg-hover hover:text-ink-1 size-[35px] rounded-[10px]"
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
  tone?: "neutral" | "accent" | "rest" | "danger";
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        NO_DRAG,
        "h-8 flex-none rounded-[10px] px-3 text-[15px] font-medium transition-colors duration-150",
        tone === "accent" && "bg-accent-soft text-accent-text",
        tone === "rest" && "bg-ok-soft text-ok",
        tone === "danger" && "bg-danger-soft text-danger",
        tone === "neutral" && "bg-hover text-ink-1 hover:bg-press"
      )}
    >
      {children}
    </button>
  );
}

export function MiniWindow() {
  usePomodoroI18n();

  const { dbReady } = useAuxWindowBoot();
  const zoom = useCancelPageZoom();
  const presets = usePomodoroPresets(dbReady);
  const { session, timing } = useLiveTiming();
  const [result, dismissResult] = useEndResult();
  const [confirming, setConfirming] = useState(false);

  const nameOf = (presetId: number) => presets.byId.get(presetId)?.name ?? pomoText("ui.focus2");
  const close = () => {
    dismissResult();
    void hidePomodoroMiniWindow();
  };
  const backToMain = async () => {
    await platform.window.showAndFocus();
    requestOpenPageInMainWindow("pomodoro");
    void hidePomodoroMiniWindow();
  };
  const view = session ? cycleView(session) : null;
  const inFocus = !session?.cycle || (session.cycle.phase === "focus" && !view?.waiting);
  const stop = () => {
    if (inFocus && timing?.willDiscard && !confirming) return setConfirming(true);
    setConfirming(false);
    void pomodoroActions.stop();
  };

  let body: ReactNode;
  let progress = 0;
  let barTone = "bg-accent";

  const cycle = session?.cycle;
  if (session && timing && cycle && view?.waiting) {
    const next = cycle.waiting?.next ?? "focus";
    progress = 1;
    barTone = "bg-ok";
    body = (
      <>
        <div className="min-w-0 flex-1">
          <div className="text-ok flex items-center gap-2 text-[15px] font-medium whitespace-nowrap">
            <Check className="size-4 flex-none" strokeWidth={2.4} />
            <span className="truncate">
              {cycle.phase === "focus"
                ? pomoText("cycle.roundDone", { round: pomoValue(cycle.round) })
                : pomoText("cycle.breakOver")}
            </span>
          </div>
          <div className="text-ink-2 mt-1 flex items-center gap-2 text-[15.5px]">
            <RoundTicks rounds={cycle.rounds} done={view.done} />
            {next === "focus" ? pomoText("cycle.timeToFocus") : pomoText("cycle.timeToBreak")}
          </div>
        </div>
        {next !== "focus" && (
          <TextButton onClick={() => void pomodoroActions.skipBreak()}>
            {pomoText("cycle.skipBreak")}
          </TextButton>
        )}
        <TextButton
          tone={next === "focus" ? "accent" : "rest"}
          onClick={() => void pomodoroActions.advance()}
        >
          {next === "focus" ? pomoText("cycle.startFocus") : pomoText("cycle.startBreak")}
        </TextButton>
      </>
    );
  } else if (session && timing && confirming && inFocus && timing.willDiscard) {
    progress = timing.progress;
    barTone = "bg-warn";
    body = (
      <>
        <div className="min-w-0 flex-1">
          <div className="text-warn flex items-center gap-2 text-[15px] font-medium">
            <AlertTriangle className="size-4" strokeWidth={1.75} />
            {pomoText("ui.lessThan5Minutes")}
          </div>
          <div className="text-ink-2 mt-1 text-[15.5px]">
            {pomoText("ui.endingNowWillNotSaveARecord")}
          </div>
        </div>
        <TextButton onClick={() => setConfirming(false)}>{pomoText("ui.resume")}</TextButton>
        <TextButton tone="danger" onClick={stop}>
          {pomoText("ui.end")}
        </TextButton>
      </>
    );
  } else if (session && timing) {
    const countdown = timing.remainMs !== undefined;
    const resting = !!view?.resting;
    progress = timing.progress;
    barTone = timing.paused ? "bg-warn" : resting ? "bg-ok" : "bg-accent";
    body = (
      <>
        <div className="min-w-0 flex-1">
          <div className="text-ink-2 flex items-center gap-2 text-[15px] whitespace-nowrap">
            {resting ? (
              <Coffee className="text-ok size-4 flex-none" strokeWidth={1.75} />
            ) : (
              <PresetDot presetId={session.presetId} className="size-2" />
            )}
            <span className="truncate">
              {resting
                ? cycle?.phase === "long-break"
                  ? pomoText("cycle.longBreakTitle")
                  : pomoText("cycle.breakTitle")
                : (session.boundTitle ?? nameOf(session.presetId))}
            </span>
            <span
              className={cn(
                timing.paused ? "text-warn font-medium" : resting ? "text-ok" : "text-ink-3"
              )}
            >
              {timing.paused
                ? pomoText("state.paused")
                : cycle
                  ? pomoText(resting ? "cycle.stateBreakShort" : "cycle.stateFocusShort")
                  : countdown
                    ? pomoText("state.remaining")
                    : pomoText("state.elapsed")}
            </span>
            {cycle && view && (
              <RoundTicks
                rounds={cycle.rounds}
                done={view.done}
                progress={resting ? undefined : timing.progress}
                resting={resting}
              />
            )}
          </div>
          <div
            className={cn(
              "mt-px text-[32px] font-medium tabular-nums leading-[1.12] tracking-[-0.02em] transition-colors duration-300",
              timing.paused && "text-ink-2"
            )}
          >
            {formatClock(timing.displayMs)}
          </div>
        </div>
        {/* min-w = 悬停控件组宽：控件浮出时不压住左侧预设名 */}
        <div
          className={cn(
            "relative flex h-10 flex-none items-center justify-end",
            resting ? "min-w-[150px]" : "min-w-[114px]"
          )}
        >
          <span
            className={cn(
              "text-ink-3 whitespace-nowrap text-[14.5px] tabular-nums transition-opacity duration-150",
              "group-hover:opacity-0",
              timing.paused && "opacity-0"
            )}
          >
            {timing.endsAt != null
              ? pomoText("status.endsAt", { time: pomoValue(formatHM(timing.endsAt)) })
              : countdown
                ? pomoText("ui.endTimeMovesWhilePaused")
                : pomoText("mode.countup")}
          </span>
          <div
            className={cn(
              "absolute right-0 top-0 flex items-center gap-0.5 transition-opacity duration-150",
              "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100",
              timing.paused && "pointer-events-auto opacity-100"
            )}
          >
            {resting && (
              <MiniButton
                label={pomoText("cycle.skipBreak")}
                onClick={() => void pomodoroActions.skipBreak()}
              >
                <SkipForward className="size-[17px]" strokeWidth={1.75} />
              </MiniButton>
            )}
            <MiniButton
              primary
              paused={timing.paused}
              resting={resting}
              label={timing.paused ? pomoText("ui.resume") : pomoText("ui.pause")}
              onClick={() => void pomodoroActions.toggle()}
            >
              {timing.paused ? (
                <Play className="ml-px size-[15px] fill-current" strokeWidth={0} />
              ) : (
                <Pause className="size-[15px] fill-current" strokeWidth={0} />
              )}
            </MiniButton>
            <MiniButton label={pomoText("ui.end")} onClick={stop}>
              <Square className="size-[17px]" strokeWidth={1.75} />
            </MiniButton>
            <MiniButton label={pomoText("ui.goToFocus")} onClick={() => void backToMain()}>
              <Expand className="size-[17px]" strokeWidth={1.75} />
            </MiniButton>
          </div>
        </div>
      </>
    );
  } else if (result?.cycle) {
    progress = 1;
    barTone = result.cycle.completed > 0 ? "bg-ok" : "bg-track";
    const preset = presets.byId.get(result.presetId);
    body = (
      <>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[15px] whitespace-nowrap">
            {result.cycle.completed > 0 ? (
              <Check className="text-ok size-4 flex-none" strokeWidth={2.4} />
            ) : (
              <AlertTriangle className="text-warn size-4 flex-none" strokeWidth={1.75} />
            )}
            <span className="truncate">
              {result.cycle.completed > 0
                ? pomoText("cycle.setDone")
                : pomoText("ui.lessThan5MinutesNotRecorded")}
            </span>
          </div>
          <div className="text-ink-2 mt-1 flex items-center gap-2 text-[15.5px]">
            <RoundTicks rounds={result.cycle.rounds} done={result.cycle.completed} />
            {pomoText("cycle.setDoneCount", { count: pomoValue(result.cycle.completed) })}
          </div>
        </div>
        {preset && (
          <TextButton tone="accent" onClick={() => void pomodoroActions.start(preset)}>
            {pomoText("cycle.startAnotherSet")}
          </TextButton>
        )}
        <MiniButton label={pomoText("ui.closeMiniWindow")} onClick={close}>
          <X className="size-[17px]" strokeWidth={1.75} />
        </MiniButton>
      </>
    );
  } else if (result) {
    progress = 1;
    barTone = result.saved ? "bg-ok" : "bg-track";
    body = (
      <>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[15px] whitespace-nowrap">
            {result.saved ? (
              <Check className="text-ok size-4 flex-none" strokeWidth={2.4} />
            ) : (
              <AlertTriangle className="text-warn size-4 flex-none" strokeWidth={1.75} />
            )}
            <span className="truncate">
              {result.saved
                ? pomoText("feedback.completedNamed", { name: pomoValue(nameOf(result.presetId)) })
                : pomoText("ui.lessThan5MinutesNotRecorded")}
            </span>
          </div>
          <div className="text-ink-2 mt-1 text-[15.5px]">
            {result.saved
              ? pomoText("status.durationWithPrefix", {
                  prefix: pomoValue(isEarlyStop(result) ? pomoText("ui.endedEarly2") : ""),
                  duration: pomoValue(pomoFormat.durationDetail(result.focusMs)),
                })
              : nameOf(result.presetId)}
          </div>
        </div>
        {presets.byId.get(result.presetId) && (
          <TextButton
            tone="accent"
            onClick={() => {
              const preset = presets.byId.get(result.presetId);
              if (preset) void pomodoroActions.start(preset);
            }}
          >
            {pomoText("ui.startAnother")}
          </TextButton>
        )}
        <MiniButton label={pomoText("ui.closeMiniWindow")} onClick={close}>
          <X className="size-[17px]" strokeWidth={1.75} />
        </MiniButton>
      </>
    );
  } else {
    body = (
      <>
        <div className="text-ink-2 flex-1 text-[15.5px]">
          {pomoText("ui.noFocusSessionRunning")}
        </div>
        <MiniButton label={pomoText("ui.closeMiniWindow")} onClick={close}>
          <X className="size-[17px]" strokeWidth={1.75} />
        </MiniButton>
      </>
    );
  }

  return (
    <div className="app-region-drag bg-surface text-ink-1 font-tau group fixed inset-0 overflow-hidden text-base antialiased select-none">
      <div
        className="relative flex h-full w-full items-center gap-3 pr-[15px] pb-0.5 pl-5"
        style={{ zoom }}
      >
        {body}
        <div className="bg-track absolute inset-x-0 bottom-0 h-1">
          <div
            className={cn("h-full transition-[width] duration-1000 ease-linear", barTone)}
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export default MiniWindow;
