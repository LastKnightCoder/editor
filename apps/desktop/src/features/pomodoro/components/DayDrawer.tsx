import { pomoText, pomoValue, usePomodoroI18n, pomoFormat } from "../i18n";
/**
 * 当天明细抽屉（非模态 Drawer，盖在账本右侧；不压暗账本，可边看边点其他天，Esc 经页面浮层仲裁关闭）：
 * 选中日的记录行 + 按预设分布。同一循环组的相邻记录在预设点之间画细连线。行尾时长可点修改；右键菜单改时长 / 删除
 * （删除立即从视图消失，Toast 撤销，稍后才落库）。
 */

import { Fragment, lazy, Suspense, useState } from "react";
import { Clock, FileText, Trash2 } from "lucide-react";
import { ContextMenu, Drawer, Menu, cn, useRetainedValue } from "@tau/ui";
import { useOverlayDismiss } from "@/page/PageProvider";
import type { PomodoroPreset, PomodoroSession } from "@/types";
import { formatDuration, formatHM, isEarlyStop, sumFocus, type SessionTiming } from "../model";
import { EarlyTag, PresetDot } from "./PomodoroBits";
import { presetDotClass } from "./presetTone";
const SessionNotes = lazy(() =>
  import("./SessionNotes").then(module => ({ default: module.SessionNotes }))
);

export function DayDrawer({
  dayStart,
  now,
  sessions,
  presetsById,
  live,
  liveTiming,
  onClose,
  onEditFocus,
  onDelete,
}: {
  /** null = 关闭 */
  dayStart: number | null;
  now: number;
  sessions: PomodoroSession[];
  presetsById: Map<number, PomodoroPreset>;
  /** 仅今天传入进行中的会话 */
  live: PomodoroSession | null;
  liveTiming: SessionTiming | null;
  onClose(): void;
  onEditFocus(session: PomodoroSession, anchor: HTMLElement): void;
  onDelete(session: PomodoroSession): void;
}) {
  usePomodoroI18n();

  const open = dayStart !== null;
  useOverlayDismiss(onClose, open);
  /* 关闭时保留最后一天做退场动画 */
  const day = useRetainedValue(dayStart) ?? 0;

  const total = sumFocus(sessions);
  const pauses = sessions.reduce((acc, s) => acc + s.pauseCount, 0);
  const first = sessions[sessions.length - 1];
  const last = sessions[0];
  const label = pomoFormat.day(day, now);
  const byPreset = new Map<number, number>();
  for (const s of sessions) byPreset.set(s.presetId, (byPreset.get(s.presetId) ?? 0) + s.focusMs);
  const mix = [...byPreset].sort((a, b) => b[1] - a[1]);
  const nameOf = (presetId: number) =>
    presetsById.get(presetId)?.name ?? pomoText("fallback.deletedPreset");

  return (
    <Drawer
      modal={false}
      open={open}
      onOpenChange={next => !next && onClose()}
      size="sm"
      label={pomoText("ui.dayDetails")}
      title={
        <span className="flex items-baseline gap-2">
          {label}
          {label !== pomoFormat.monthDay(day) && (
            <span className="text-ink-3 text-tau-sm font-normal">
              {pomoFormat.monthDay(day)} {pomoFormat.weekday(day)}
            </span>
          )}
        </span>
      }
      subtitle={
        <span className="text-ink-2 block tabular-nums">
          {sessions.length ? (
            <>
              <b className="text-ink-1 font-semibold">{sessions.length}</b>{" "}
              {pomoText("unit.countSeparator", { count: sessions.length })}{" "}
              <b className="text-ink-1 font-semibold">{pomoFormat.durationDetail(total)}</b> ·{" "}
              {formatHM(first.startTime)}–{formatHM(last.endTime ?? last.startTime)}
              {pauses > 0 && pomoText("status.pausesSuffix", { count: pomoValue(pauses) })}
            </>
          ) : live ? (
            pomoText("ui.todaySFirstFocusSessionIsRunning")
          ) : (
            pomoText("ui.noFocusRecordsForThisDay2")
          )}
        </span>
      }
      bodyClassName="pl-3"
    >
      {live && liveTiming && (
        <div className="flex min-h-9 items-center gap-2.5 rounded-[9px] pr-3 pl-2.5">
          <span className="text-ink-2 text-tau-meta min-w-[11.5ch] flex-none whitespace-nowrap tabular-nums">
            {formatHM(live.startTime)}
            <span className="text-ink-3">–</span>
          </span>
          <PresetDot presetId={live.presetId} exists={presetsById.has(live.presetId)} />
          <span className="truncate font-medium">{nameOf(live.presetId)}</span>
          <span className="bg-accent-soft text-accent-text text-tau-micro inline-flex h-5 flex-none items-center rounded-[6px] px-1.5">
            {liveTiming.paused ? pomoText("state.paused") : pomoText("state.running")}
          </span>
          <span className="flex-1" />
          <span className="text-accent-text text-tau-meta font-medium tabular-nums">
            {formatDuration(liveTiming.elapsedMs)}
          </span>
        </div>
      )}
      {sessions.map((s, i) => (
        <SessionRow
          key={s.id}
          session={s}
          linkUp={s.cycleId != null && sessions[i - 1]?.cycleId === s.cycleId}
          linkDown={s.cycleId != null && sessions[i + 1]?.cycleId === s.cycleId}
          name={s.boundTitle ? `${nameOf(s.presetId)} · ${s.boundTitle}` : nameOf(s.presetId)}
          exists={presetsById.has(s.presetId)}
          onEditFocus={onEditFocus}
          onDelete={onDelete}
        />
      ))}

      {mix.length > 0 && (
        <div className="border-line-2 mt-3 border-t px-2.5 pt-3.5">
          <h3 className="text-tau-body mb-2 font-semibold">{pomoText("ui.byPreset")}</h3>
          {/* 各行共用一张网格：名字列取最长名字（放不下才截断），进度条至少 56px，时长列按内容 */}
          <div className="text-ink-2 text-tau-sm grid auto-rows-[24px] grid-cols-[minmax(0,max-content)_minmax(56px,1fr)_auto] items-center gap-x-2.5">
            {mix.map(([presetId, ms]) => (
              <Fragment key={presetId}>
                <span
                  title={nameOf(presetId)}
                  className="flex min-w-0 items-center gap-1.5 whitespace-nowrap"
                >
                  <PresetDot presetId={presetId} exists={presetsById.has(presetId)} />
                  <span className="truncate">{nameOf(presetId)}</span>
                </span>
                <span className="bg-track h-1.5 overflow-hidden rounded-full">
                  <span
                    className={cn(
                      "block h-full rounded-full",
                      presetDotClass(presetId, presetsById.has(presetId))
                    )}
                    style={{ width: `${(ms / total) * 100}%` }}
                  />
                </span>
                <span className="text-ink-1 text-right tabular-nums">{formatDuration(ms)}</span>
              </Fragment>
            ))}
          </div>
        </div>
      )}
    </Drawer>
  );
}

export function SessionRow({
  session,
  name,
  exists,
  linkUp,
  linkDown,
  onEditFocus,
  onDelete,
}: {
  session: PomodoroSession;
  /** 与上 / 下一行同属一个循环组：在预设点上下画连线 */
  linkUp?: boolean;
  linkDown?: boolean;
  name: string;
  exists: boolean;
  onEditFocus(session: PomodoroSession, anchor: HTMLElement): void;
  onDelete(session: PomodoroSession): void;
}) {
  usePomodoroI18n();

  const [durationEl, setDurationEl] = useState<HTMLButtonElement | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  const menu = (
    <>
      <Menu.Item
        icon={<Clock className="size-[15px]" strokeWidth={1.75} />}
        onSelect={() => durationEl && onEditFocus(session, durationEl)}
      >
        {pomoText("ui.editFocusDuration")}
      </Menu.Item>
      <Menu.Separator />
      <Menu.Item
        danger
        icon={<Trash2 className="size-[15px]" strokeWidth={1.75} />}
        onSelect={() => onDelete(session)}
      >
        {pomoText("ui.deleteRecord")}
      </Menu.Item>
    </>
  );
  return (
    <div>
      <ContextMenu content={menu}>
        <div className="hover:bg-hover flex min-h-9 items-center gap-2 rounded-[9px] pr-1 pl-2.5">
          <span className="text-ink-2 text-tau-meta min-w-[11.5ch] flex-none whitespace-nowrap tabular-nums">
            {formatHM(session.startTime)}
            <span className="text-ink-3">–{formatHM(session.endTime ?? session.startTime)}</span>
          </span>
          <span className="relative grid flex-none place-items-center self-stretch">
            {linkUp && (
              <i className="bg-line-1 absolute top-0 bottom-1/2 left-1/2 mb-1.5 w-px -translate-x-1/2" />
            )}
            {linkDown && (
              <i className="bg-line-1 absolute top-1/2 bottom-0 left-1/2 mt-1.5 w-px -translate-x-1/2" />
            )}
            <PresetDot presetId={session.presetId} exists={exists} />
          </span>
          {/* min-w-0：名字随空间截断，整行不溢出——溢出量随时长文本变化会让各行右缘错位 */}
          <span
            title={name}
            className={cn("min-w-0 truncate", exists ? "font-medium" : "text-ink-3")}
          >
            {name}
          </span>
          {isEarlyStop(session) && <EarlyTag />}
          <button
            type="button"
            aria-label={pomoText("notes.open")}
            aria-expanded={showNotes}
            onClick={() => setShowNotes(value => !value)}
            className="text-ink-2 hover:text-accent-text ml-auto flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-1.5 outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
          >
            <FileText className="size-[14px]" aria-hidden />
            {pomoText("notes.label")}
          </button>
          <button
            ref={setDurationEl}
            type="button"
            title={pomoText("ui.editFocusDuration")}
            onClick={e => onEditFocus(session, e.currentTarget)}
            className="text-tau-meta hover:text-accent-text h-6 flex-none rounded-[7px] px-1.5 font-medium tabular-nums transition-colors duration-150 outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
          >
            {formatDuration(session.focusMs)}
          </button>
        </div>
      </ContextMenu>
      {showNotes && (
        <Suspense
          fallback={
            <p role="status" className="text-ink-2 px-3 py-2">
              {pomoText("notes.loading")}
            </p>
          }
        >
          <SessionNotes key={session.id} sessionId={session.id} />
        </Suspense>
      )}
    </div>
  );
}
