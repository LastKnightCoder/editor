import { pomoText, pomoValue, usePomodoroI18n, pomoFormat } from "../i18n";
/**
 * 专注左栏：预设纵向列表（点行打开预设详情抽屉，点行尾 ▶ 或数字键直接开始），
 * 专注中顶部换成竖版播放器（时间 / 状态 / 进度线 / 小窗 · 沉浸 / 背景音 / 结束 / 暂停继续）。
 * 「专注于…」可选关联今天的日程或待办：开始前由页面暂存、随任一开始入口带上；专注中直接改会话绑定。
 *
 * 预设行的数字键提示与 ▶ 按钮在固定点击区域内交叉淡入，提示层不接收指针事件。
 * 行可纵向拖动排序（落 reorderPomodoroPresets），右键开始 / 编辑 / 归档；专注中不可开始（详情照常可看）。
 * 结束时专注不足 5 分钟：弹确认对话框（主进程会直接丢弃这次记录）。
 */

import { useState, type DragEvent } from "react";
import {
  Archive,
  Coffee,
  Expand,
  Music,
  Pause,
  Pencil,
  PictureInPicture2,
  Play,
  Plus,
  SkipForward,
  Square,
} from "lucide-react";
import { Button, ConfirmDialog, ContextMenu, IconButton, Menu, Tooltip, cn, toast } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import { isElectron } from "@/electron";
import { openPomodoroImmersiveWindow, openPomodoroMiniWindow } from "@/commands/window";
import type { PomodoroBindTarget, PomodoroPreset, PomodoroSession } from "@/types";
import { cycleView, formatClock, formatHM, type SessionTiming } from "../model";
import { pomodoroActions } from "../timerStore";
import { BindPicker, type BindChoice } from "./BindPicker";
import { PresetDot } from "./PomodoroBits";
import { RoundTicks } from "./CycleBits";
import { SoundPopover } from "./SoundPopover";

export function FocusRail({
  presets,
  session,
  timing,
  presetName,
  openPresetId,
  bind,
  onBind,
  onStart,
  onOpen,
  onCreate,
  onEdit,
  onArchive,
  onReorder,
}: {
  presets: PomodoroPreset[];
  session: PomodoroSession | null;
  timing: SessionTiming | null;
  presetName: string;
  /** 详情抽屉打开中的预设 */
  openPresetId: number | null;
  /** 开始前暂存的「专注于…」选择 */
  bind: BindChoice | null;
  onBind(choice: BindChoice | null): void;
  onStart(preset: PomodoroPreset): void;
  onOpen(preset: PomodoroPreset): void;
  onCreate(anchor: HTMLElement): void;
  onEdit(preset: PomodoroPreset, anchor: HTMLElement): void;
  onArchive(preset: PomodoroPreset): void;
  onReorder(orderedIds: number[]): void;
}) {
  usePomodoroI18n();

  const live = session !== null && timing !== null;
  return (
    <aside className="flex min-h-0 min-w-0 flex-col pt-3 pr-4 pb-4 pl-6">
      {live ? (
        <Player
          key={session.cycle?.cycleId ?? session.startTime}
          session={session}
          timing={timing}
          preset={presets.find(p => p.id === session.presetId) ?? null}
          presetName={presetName}
        />
      ) : (
        <div className="mb-2 px-2.5">
          <h2 className="text-tau-title font-semibold">{pomoText("ui.startFocusSession")}</h2>
          <p className="text-ink-3 text-tau-sm mt-0.5">
            {presets.length
              ? pomoText("ui.selectOrPressANumberToStartSelectA")
              : pomoText("ui.createAPresetFirst")}
          </p>
          <BindPicker value={bind} onChange={onBind} className="-mx-2 mt-1.5 w-[calc(100%+16px)]" />
        </div>
      )}
      <PresetList
        presets={presets}
        disabled={live}
        onStart={onStart}
        openPresetId={openPresetId}
        onOpen={onOpen}
        onCreate={onCreate}
        onEdit={onEdit}
        onArchive={onArchive}
        onReorder={onReorder}
      />
    </aside>
  );
}

/* ---------- 预设列表 ---------- */

function PresetList({
  presets,
  disabled,
  onStart,
  openPresetId,
  onOpen,
  onCreate,
  onEdit,
  onArchive,
  onReorder,
}: {
  presets: PomodoroPreset[];
  /** 专注中：不可开始、不可拖动，详情与右键编辑 / 归档照常 */
  disabled: boolean;
  onStart(preset: PomodoroPreset): void;
  openPresetId: number | null;
  onOpen(preset: PomodoroPreset): void;
  onCreate(anchor: HTMLElement): void;
  onEdit(preset: PomodoroPreset, anchor: HTMLElement): void;
  onArchive(preset: PomodoroPreset): void;
  onReorder(orderedIds: number[]): void;
}) {
  usePomodoroI18n();

  const [drag, setDrag] = useState<{ id: number; overId: number | null; before: boolean } | null>(
    null
  );

  const start = (preset: PomodoroPreset) => {
    if (!disabled) onStart(preset);
  };

  const onDragOver = (e: DragEvent<HTMLElement>, target: PomodoroPreset) => {
    if (!drag) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    if (drag.overId !== target.id || drag.before !== before)
      setDrag({ ...drag, overId: target.id, before });
  };
  const onDrop = (e: DragEvent<HTMLElement>, target: PomodoroPreset) => {
    e.preventDefault();
    if (!drag || drag.id === target.id) return setDrag(null);
    const ids = presets.map(p => p.id).filter(id => id !== drag.id);
    ids.splice(ids.indexOf(target.id) + (drag.before ? 0 : 1), 0, drag.id);
    setDrag(null);
    onReorder(ids);
  };

  return (
    <>
      {disabled && (
        <h3 className="text-ink-3 text-tau-sm mt-5 mb-1 px-2.5">
          {pomoText("ui.presetsEndTheCurrentSessionToStartAnother")}
        </h3>
      )}
      {/* -mr-1.5：FadeScroll 右侧 6px 透明边吃进栏内边距，行右缘与标题对齐 */}
      <FadeScroll className="-mr-1.5 flex min-h-0 flex-1 flex-col gap-px py-1">
        {presets.map((preset, index) => (
          <ContextMenu
            key={preset.id}
            content={
              <>
                <Menu.Item
                  disabled={disabled}
                  icon={<Play className="size-[15px]" strokeWidth={1.75} />}
                  onSelect={() => start(preset)}
                >
                  {pomoText("ui.startFocusSession")}
                </Menu.Item>
                <Menu.Item
                  icon={<Pencil className="size-[15px]" strokeWidth={1.75} />}
                  onSelect={() => {
                    const el = document.querySelector<HTMLElement>(
                      `[data-preset-chip="${preset.id}"]`
                    );
                    if (el) onEdit(preset, el);
                  }}
                >
                  {pomoText("ui.edit")}
                </Menu.Item>
                <Menu.Separator />
                <Menu.Item
                  icon={<Archive className="size-[15px]" strokeWidth={1.75} />}
                  onSelect={() => onArchive(preset)}
                >
                  {pomoText("ui.archive")}
                </Menu.Item>
              </>
            }
          >
            <div
              onDragOver={e => onDragOver(e, preset)}
              onDrop={e => onDrop(e, preset)}
              className={cn(
                "group/chip text-tau-body relative flex min-h-10 w-full flex-none items-stretch rounded-[10px] text-left font-medium",
                "transition-[background,opacity,box-shadow] duration-150",
                openPresetId === preset.id ? "bg-selected" : "hover:bg-hover",
                drag?.id === preset.id && "opacity-40",
                drag?.overId === preset.id &&
                  drag.id !== preset.id &&
                  (drag.before
                    ? "shadow-[inset_0_2px_0_var(--tau-accent)]"
                    : "shadow-[inset_0_-2px_0_var(--tau-accent)]")
              )}
            >
              <button
                type="button"
                draggable={!disabled}
                aria-current={openPresetId === preset.id || undefined}
                data-preset-chip={preset.id}
                title={
                  disabled
                    ? preset.name
                    : pomoText("preset.rowHint", {
                        name: pomoValue(preset.name),
                      })
                }
                onClick={() => onOpen(preset)}
                onDragStart={e => {
                  e.dataTransfer.effectAllowed = "move";
                  setDrag({ id: preset.id, overId: null, before: true });
                }}
                onDragEnd={() => setDrag(null)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[10px] pl-2.5 text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
              >
                <PresetDot presetId={preset.id} />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    openPresetId === preset.id && "text-accent-text"
                  )}
                >
                  {preset.name}
                </span>
                <span className="text-ink-3 text-tau-sm flex-none font-normal tabular-nums">
                  {pomoFormat.presetShort(preset)}
                </span>
              </button>
              <span className="relative grid w-9 flex-none place-items-center">
                {index < 9 && (
                  <kbd
                    className={cn(
                      "bg-hover text-ink-2 pointer-events-none grid size-[18px] place-items-center rounded-[5px] font-mono text-[11px] leading-none transition-opacity duration-150",
                      !disabled && "group-hover/chip:opacity-0 group-focus-within/chip:opacity-0"
                    )}
                  >
                    {index + 1}
                  </kbd>
                )}
                {!disabled && (
                  <button
                    type="button"
                    aria-label={pomoText("action.startPreset", { name: pomoValue(preset.name) })}
                    title={pomoText("action.startPresetShortcut", {
                      name: pomoValue(preset.name),
                      shortcut: pomoValue(index < 9 ? `（${index + 1}）` : ""),
                    })}
                    data-preset-start={preset.id}
                    onClick={() => start(preset)}
                    className="group/start absolute inset-0 grid cursor-pointer place-items-center rounded-[10px] opacity-0 transition-opacity duration-150 outline-none group-focus-within/chip:opacity-100 group-hover/chip:opacity-100 focus-visible:shadow-[var(--tau-focus-ring)]"
                  >
                    <span className="bg-accent text-ink-inverse group-hover/start:bg-accent-hover grid size-6 place-items-center rounded-full transition-colors">
                      <Play className="ml-px size-2.5 fill-current" strokeWidth={0} />
                    </span>
                  </button>
                )}
              </span>
            </div>
          </ContextMenu>
        ))}
        {presets.length === 0 && (
          <button
            type="button"
            onClick={e => onCreate(e.currentTarget)}
            className="border-line-1 text-ink-2 hover:bg-hover hover:text-ink-1 text-tau-body inline-flex h-10 flex-none items-center gap-1.5 rounded-[10px] border border-dashed px-3 transition-colors duration-150"
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
            {pomoText("ui.newPreset")}
          </button>
        )}
      </FadeScroll>
    </>
  );
}

/* ---------- 专注中：竖版播放器 ---------- */

/** 会话当前绑定（选择器高亮用）：有事件按事件，否则按待办 */
function sessionTarget(session: PomodoroSession): PomodoroBindTarget {
  return session.boundEventId != null
    ? { kind: "event", eventId: session.boundEventId }
    : { kind: "todo", todoId: session.boundTodoId ?? 0 };
}

function Player({
  session,
  timing,
  preset,
  presetName,
}: {
  session: PomodoroSession;
  timing: SessionTiming;
  /** 循环会话用来推算下一阶段时长；预设被删时为 null */
  preset: PomodoroPreset | null;
  presetName: string;
}) {
  usePomodoroI18n();

  const [confirming, setConfirming] = useState(false);
  const countdown = timing.remainMs !== undefined;
  const cycle = session.cycle;
  const view = cycleView(session);
  const resting = !!view?.resting;
  const inFocus = !cycle || (cycle.phase === "focus" && !cycle.waiting);

  const stop = () => {
    if (inFocus && timing.willDiscard) return setConfirming(true);
    void pomodoroActions.stop();
  };
  const skip = () =>
    void pomodoroActions.skipBreak().catch(() => toast.error(pomoText("cycle.couldNotSkip")));
  const advance = () =>
    void pomodoroActions.advance().catch(() => toast.error(pomoText("cycle.couldNotAdvance")));

  if (cycle && view?.waiting) {
    const next = cycle.waiting?.next ?? "focus";
    const nextMinutes =
      next === "focus"
        ? (preset?.durationMin ?? 0)
        : next === "break"
          ? (preset?.breakMin ?? 0)
          : (preset?.longBreakMin ?? 0);
    return (
      <section className="border-line-1 relative flex-none overflow-hidden rounded-[18px] border px-5 pt-4 pb-4">
        <div className="flex items-center gap-[7px] font-semibold">
          <PresetDot presetId={session.presetId} />
          <span className="min-w-0 truncate">{session.boundTitle ?? presetName}</span>
          <span className="text-ok text-tau-sm ml-auto flex-none font-medium">
            {cycle.phase === "focus"
              ? pomoText("cycle.roundDone", { round: pomoValue(cycle.round) })
              : pomoText("cycle.breakOver")}
          </span>
        </div>
        <div className="mt-2.5 text-[26px] leading-tight font-medium tracking-[-0.02em]">
          {next === "focus" ? pomoText("cycle.timeToFocus") : pomoText("cycle.timeToBreak")}
        </div>
        <div className="text-ink-2 text-tau-meta mt-0.5">
          {pomoText(next === "focus" ? "cycle.nextFocus" : "cycle.nextBreak", {
            minutes: pomoValue(nextMinutes),
          })}
        </div>
        <div className="text-ink-2 text-tau-sm mt-2 flex items-center tabular-nums">
          <RoundTicks rounds={cycle.rounds} done={view.done} className="mr-1.5" />
          {pomoText("cycle.doneOf", {
            round: pomoValue(view.done),
            rounds: pomoValue(cycle.rounds),
          })}
        </div>
        <div className="mt-3.5 flex items-center gap-1">
          {next !== "focus" && (
            <Button variant="ghost" size="sm" onClick={skip}>
              {pomoText("cycle.skipBreak")}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={stop}>
            {pomoText("ui.end")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className={cn("ml-auto", next !== "focus" && "bg-ok hover:bg-ok")}
            onClick={advance}
          >
            {next === "focus" ? pomoText("cycle.startFocus") : pomoText("cycle.startBreak")}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="border-line-1 relative flex-none overflow-hidden rounded-[18px] border px-5 pt-4 pb-4">
      <div className="flex items-center gap-[7px] font-semibold">
        {resting ? (
          <Coffee className="text-ok size-4 flex-none" strokeWidth={1.75} />
        ) : (
          <PresetDot presetId={session.presetId} />
        )}
        {/* 有关联时主标题是关联对象，预设名降为副文字 */}
        <span className="min-w-0 truncate">
          {resting
            ? cycle?.phase === "long-break"
              ? pomoText("cycle.longBreakTitle")
              : pomoText("cycle.breakTitle")
            : (session.boundTitle ?? presetName)}
        </span>
        {(resting || session.boundTitle) && (
          <span className="text-ink-3 text-tau-sm min-w-[3em] shrink truncate font-normal">
            {presetName}
          </span>
        )}
        <span
          className={cn(
            "text-tau-sm ml-auto flex-none font-medium",
            timing.paused ? "text-warn" : resting ? "text-ok" : "text-accent-text"
          )}
        >
          {timing.paused
            ? pomoText("state.paused")
            : cycle
              ? pomoText(resting ? "cycle.stateBreak" : "cycle.stateFocus")
              : countdown
                ? pomoText("state.remaining")
                : pomoText("state.elapsed")}
          {session.pauseCount > 0 && (
            <span className="text-ink-3 font-normal">
              {" "}
              {pomoText("status.pausesSuffix", { count: pomoValue(session.pauseCount) })}
            </span>
          )}
        </span>
      </div>
      <div
        className={cn(
          "mt-2 text-[44px] leading-none font-medium tracking-[-0.03em] tabular-nums",
          timing.paused && "text-ink-2"
        )}
      >
        {formatClock(timing.displayMs)}
      </div>
      {/* 栏窄：只放起止时间一行，暂停次数移到状态标签后，避免折行 */}
      {cycle && view ? (
        <div className="text-ink-2 text-tau-sm mt-2 flex items-center truncate whitespace-nowrap tabular-nums">
          <RoundTicks
            rounds={cycle.rounds}
            done={view.done}
            progress={resting ? undefined : timing.progress}
            resting={resting}
            className="mr-1.5"
          />
          {resting
            ? pomoText("cycle.doneOf", {
                round: pomoValue(view.done),
                rounds: pomoValue(cycle.rounds),
              })
            : pomoText("cycle.roundOf", {
                round: pomoValue(cycle.round),
                rounds: pomoValue(cycle.rounds),
              })}
          {timing.endsAt != null && (
            <span className="truncate">
              {" · "}
              {resting && cycle.phase === "break"
                ? pomoText("cycle.nextRoundAt", { time: pomoValue(formatHM(timing.endsAt)) })
                : pomoText("cycle.endAt", { time: pomoValue(formatHM(timing.endsAt)) })}
            </span>
          )}
        </div>
      ) : (
        <div className="text-ink-2 text-tau-sm mt-2 truncate whitespace-nowrap tabular-nums">
          {formatHM(session.startTime)} {pomoText("ui.start")}
          {timing.endsAt != null &&
            pomoText("status.endArrow", { time: pomoValue(formatHM(timing.endsAt)) })}
        </div>
      )}

      {resting ? (
        <p className="text-ink-3 text-tau-meta mt-2.5">{pomoText("cycle.breakHint")}</p>
      ) : (
        <BindPicker
          value={
            session.boundTitle
              ? { target: sessionTarget(session), title: session.boundTitle }
              : null
          }
          onChange={choice =>
            void pomodoroActions
              .bind(choice?.target ?? null)
              .catch(() => toast.error(pomoText("ui.couldNotLink")))
          }
          className="-mx-2 mt-1.5 w-[calc(100%+16px)]"
        />
      )}

      <div className="bg-track mt-3 h-[3px] overflow-hidden rounded-full">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-1000 ease-linear",
            timing.paused ? "bg-warn" : resting ? "bg-ok" : "bg-accent"
          )}
          style={{ width: `${timing.progress * 100}%` }}
        />
      </div>

      <div className="mt-3.5 flex items-center gap-0.5">
        {isElectron && (
          <>
            <Tooltip content={pomoText("ui.miniWindow")}>
              <IconButton
                aria-label={pomoText("ui.miniWindow")}
                onClick={() => void openPomodoroMiniWindow()}
              >
                <PictureInPicture2 className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
            <Tooltip content={pomoText("ui.immersiveI")}>
              <IconButton
                aria-label={pomoText("ui.immersive")}
                onClick={() => void openPomodoroImmersiveWindow()}
              >
                <Expand className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          </>
        )}
        <SoundPopover
          trigger={
            <IconButton aria-label={pomoText("ui.sound")} title={pomoText("ui.sound")}>
              <Music className="size-4" strokeWidth={1.75} />
            </IconButton>
          }
        />
        <Tooltip content={pomoText("ui.end")}>
          <IconButton aria-label={pomoText("ui.end")} onClick={stop}>
            <Square className="size-4" strokeWidth={1.75} />
          </IconButton>
        </Tooltip>
        {resting && (
          <Button variant="ghost" size="sm" className="ml-1" onClick={skip}>
            <SkipForward className="size-3.5" strokeWidth={1.75} />
            {pomoText("cycle.skipBreak")}
          </Button>
        )}
        <button
          type="button"
          aria-label={timing.paused ? pomoText("ui.resume") : pomoText("ui.pause")}
          title={pomoText("action.spaceShortcut", {
            action: pomoValue(timing.paused ? pomoText("ui.resume") : pomoText("ui.pause")),
          })}
          onClick={() => void pomodoroActions.toggle()}
          className={cn(
            "text-ink-inverse ml-auto grid size-[42px] flex-none place-items-center rounded-full transition-colors duration-150",
            timing.paused ? "bg-warn" : resting ? "bg-ok" : "bg-accent hover:bg-accent-hover"
          )}
        >
          {timing.paused ? (
            <Play className="ml-0.5 size-[15px] fill-current" strokeWidth={0} />
          ) : (
            <Pause className="size-[15px] fill-current" strokeWidth={0} />
          )}
        </button>
      </div>

      {/* 确认期间计时照走；越过 5 分钟后点「仍然结束」即正常记录 */}
      <ConfirmDialog
        open={confirming && inFocus}
        onOpenChange={setConfirming}
        title={pomoText("ui.endThisFocusSession")}
        description={pomoText("ui.thisSessionIsUnder5MinutesAndWillNot")}
        cancelText={pomoText("ui.keepFocusing")}
        confirmText={pomoText("ui.endAnyway")}
        danger
        onConfirm={() => void pomodoroActions.stop()}
      />
    </section>
  );
}
