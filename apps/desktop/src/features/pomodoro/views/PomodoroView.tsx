import { pomoText, pomoValue, usePomodoroI18n, type PomodoroMessageKey, pomoFormat } from "../i18n";
/**
 * 番茄专注页 · 时间账本：一整张纸，纸顶固定工具栏（标题 + 今日摘要 + 已归档 + 新建预设），
 * 纸内左栏专注（预设纵向列表，行尾 ▶ / 数字键开始；专注中顶部换成播放器）+ 右侧账本（日 × 时账本 +
 * 时段分布 + 预设图例，或「全部」概览）。点预设打开预设详情抽屉、点某天打开当天明细抽屉
 * （都是非模态、盖在账本右侧，同一时刻只开一个）。
 * 账本窗口由标题旁的时间导航决定（翻页、快捷范围含「全部」、任意起止）。
 *
 * 计时在主进程：页面只镜像会话（timerStore），离开页面计时照常，侧栏入口挂实时计时。
 * 删除（记录 / 预设）不二次确认：立即从视图消失 + Toast 撤销，toast 关闭后才落库，离开页面立即落库。
 * 键盘（仅本页在栈顶、焦点不在输入 / 按钮上）：空格暂停继续、1–9 开始第 N 个预设、I 进入沉浸。
 * 「专注于…」的选择在开始前暂存在本页（随保活保留），任何开始入口都带上它，开始后清空。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, Plus, Trash2 } from "lucide-react";
import { Button, IconButton, Loading, Menu, toast } from "@tau/ui";
import { usePage } from "@/page/PageProvider";
import { isEditableTarget } from "@tau/ui";
import { isElectron } from "@/electron";
import { openPomodoroImmersiveWindow } from "@/commands/window";
import type { PomodoroPreset, PomodoroSession } from "@/types";
import {
  HOUR_MS,
  formatDuration,
  groupByDay,
  isEarlyStop,
  startOfDay,
  streakDays,
  sumFocus,
} from "../model";
import {
  WINDOW_DAYS,
  useInvalidateOnSessionEnd,
  usePomodoroMutations,
  usePomodoroPresets,
  usePomodoroSessions,
  useAllSessions,
  useEarliestDay,
  useWindowSessions,
  type PresetDraft,
} from "../queries";
import {
  lastDays,
  lastDaysKey,
  resolveQuick,
  windowAround,
  windowDays,
  type DayWindow,
  type QuickKey,
} from "../range";
import { pomodoroActions, useLiveTiming, usePomodoroTimer } from "../timerStore";
import { DayDrawer } from "../components/DayDrawer";
import { FocusRail } from "../components/FocusRail";
import { PresetDrawer } from "../components/PresetDrawer";
import { FocusEditorPopover } from "../components/FocusEditorPopover";
import { Ledger, LedgerHeader, PresetLegend } from "../components/Ledger";
import { AllOverview } from "../components/AllOverview";
import { RangeNav } from "../components/RangeNav";
import { PresetDot } from "../components/PomodoroBits";
import { useAppContextProvider } from "@/hooks/useAppContextProvider";
import { PresetEditorPopover } from "../components/PresetEditorPopover";
import { SessionPeekPopover } from "../components/SessionPeekPopover";
import type { BindChoice } from "../components/BindPicker";

const UNDO_MS = 5000;
/** 账本视图：按天窗口（快捷项滚动跟随今天，手选为固定起止）或「全部」概览 */
type LedgerView = { kind: "all" } | { kind: "days"; key: QuickKey | null; manual: DayWindow };

/** 分钟级「现在」：跨零点后今天 / 账本窗口自动滚动 */
function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // 页面停驻（Activity hidden）期间 interval 已销毁；恢复时先对齐一次，不等 60s 后的首跳
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** 延迟落库的删除：立即隐藏，撤销 toast 关闭时执行 commit（悬停冻结连带延长撤销窗口，无死按钮）；撤销即取消；卸载时立即落库 */
function useDeferredDelete(commit: (id: number) => Promise<unknown>, errorKey: PomodoroMessageKey) {
  const [pending, setPending] = useState<ReadonlySet<number>>(() => new Set());
  const pendingCommits = useRef(new Set<number>());
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const drop = (id: number) =>
    setPending(prev => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  const flush = (id: number) => {
    if (!pendingCommits.current.has(id)) return;
    pendingCommits.current.delete(id);
    commitRef
      .current(id)
      .catch(() => toast.error(pomoText(errorKey)))
      .finally(() => drop(id));
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(
    () => () => {
      for (const id of [...pendingCommits.current]) flushRef.current(id);
    },
    []
  );

  const schedule = (id: number, message: string) => {
    setPending(prev => new Set(prev).add(id));
    pendingCommits.current.add(id);
    toast.info(message, {
      duration: UNDO_MS,
      onClose: () => flushRef.current(id),
      action: {
        get label() {
          return pomoText("ui.undo");
        },
        onClick: () => {
          // 撤销先于 onClose 触发：摘掉待落库条目后，随后的 onClose 空转
          pendingCommits.current.delete(id);
          drop(id);
        },
      },
    });
  };
  return { pending, schedule };
}

export function PomodoroView() {
  usePomodoroI18n();

  const { navigator } = usePage();
  const minuteNow = useMinuteNow();
  const { session: live, timing, now: secondNow } = useLiveTiming();
  const now = live ? secondNow : minuteNow;
  const presets = usePomodoroPresets();
  const recent = usePomodoroSessions(minuteNow);
  const earliest = useEarliestDay();
  const mutations = usePomodoroMutations();
  useInvalidateOnSessionEnd();
  useAppContextProvider("pomodoro-view", "番茄专注", () => ({
    activeSession: live
      ? {
          id: live.id,
          presetId: live.presetId,
          status: live.status,
          boundTodoId: live.boundTodoId ?? null,
          boundEventId: live.boundEventId ?? null,
          boundTitle: live.boundTitle ?? null,
          cycle: live.cycle ?? null,
        }
      : null,
    activePresetCount: presets.active.length,
  }));
  const [pendingBind, setPendingBind] = useState<BindChoice | null>(null);
  // 有事件先去日程（任务型事件也在那里）；事件已删时日程页安全兜底
  const openBinding = (session: PomodoroSession) => {
    if (session.boundEventId != null) navigator.push("schedule", { eventId: session.boundEventId });
    else if (session.boundTodoId != null)
      navigator.push("todos", { selectedId: session.boundTodoId });
  };
  const startPreset = (preset: PomodoroPreset) =>
    void pomodoroActions
      .start(preset, pendingBind?.target)
      .then(() => setPendingBind(null))
      .catch(() => toast.error(pomoText("ui.couldNotStartFocusSession")));

  const [ledger, setLedger] = useState<LedgerView>(() => ({
    kind: "days",
    key: "last14",
    manual: lastDays(14, Date.now()),
  }));
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(Date.now()));
  const [detailOpen, setDetailOpen] = useState(false);
  const [openPresetId, setOpenPresetId] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [editor, setEditor] = useState<{
    preset: PomodoroPreset | null;
    anchor: HTMLElement;
  } | null>(null);
  const [focusEdit, setFocusEdit] = useState<{
    session: PomodoroSession;
    anchor: HTMLElement;
  } | null>(null);
  const [peek, setPeek] = useState<{ session: PomodoroSession; anchor: HTMLElement } | null>(null);

  const sessionDeletes = useDeferredDelete(mutations.deleteSession, "ui.couldNotDeleteRecord");
  const presetDeletes = useDeferredDelete(mutations.deletePreset, "ui.couldNotDeletePreset");

  /* ---------- 结束回报（仅本页可见时；Activity 恢复时不补报旧结果） ---------- */
  const lastResult = usePomodoroTimer(s => s.lastResult);
  const seenSeq = useRef(lastResult?.seq ?? 0);
  useEffect(() => {
    if (!lastResult || lastResult.seq <= seenSeq.current) return;
    seenSeq.current = lastResult.seq;
    if (Date.now() - lastResult.endedAt > 10_000) return;
    const name = presets.byId.get(lastResult.presetId)?.name ?? pomoText("ui.focus2");
    if (lastResult.cycle) {
      const { completed, rounds } = lastResult.cycle;
      if (completed === 0) toast.info(pomoText("ui.lessThan5MinutesThisSessionWasNotRecorded"));
      else if (completed >= rounds)
        toast.success(
          pomoText("feedback.cycleCompleted", {
            name: pomoValue(name),
            count: pomoValue(completed),
          })
        );
      else
        toast.info(
          pomoText("feedback.cycleEnded", {
            name: pomoValue(name),
            count: pomoValue(completed),
            rounds: pomoValue(rounds),
          })
        );
      return;
    }
    if (!lastResult.saved) toast.info(pomoText("ui.lessThan5MinutesThisSessionWasNotRecorded"));
    else if (isEarlyStop(lastResult))
      toast.info(
        pomoText("feedback.endedEarly", {
          name: pomoValue(name),
          duration: pomoValue(pomoFormat.durationDetail(lastResult.focusMs)),
        })
      );
    else
      toast.success(
        pomoText("feedback.completed", {
          name: pomoValue(name),
          duration: pomoValue(pomoFormat.durationDetail(lastResult.focusMs)),
        })
      );
  }, [lastResult, presets.byId]);

  /* ---------- 键盘 ---------- */
  const keyState = useRef({ live, active: presets.active, start: startPreset });
  keyState.current = { live, active: presets.active, start: startPreset };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (navigator.current()?.key !== "pomodoro") return;
      const target = e.target;
      if (
        isEditableTarget(target) ||
        (target instanceof Element &&
          target.closest("button, [role=button], [role=menu], [role=dialog], [data-float-card]"))
      )
        return;
      const { live: current, active, start } = keyState.current;
      if (e.key === " " && current) {
        e.preventDefault();
        void pomodoroActions.toggle();
      } else if (/^[1-9]$/.test(e.key) && !current) {
        const preset = active[Number(e.key) - 1];
        if (preset) start(preset);
      } else if ((e.key === "i" || e.key === "I") && current && isElectron) {
        void openPomodoroImmersiveWindow();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigator]);

  /* ---------- 派生 ---------- */
  const today = startOfDay(minuteNow);
  // 快捷项窗口随日期滚动（跨零点后「近 14 天」自动前移），手选窗口固定
  const dayWindow: DayWindow =
    ledger.kind === "days"
      ? ((ledger.key && resolveQuick(ledger.key, minuteNow, earliest)) ?? ledger.manual)
      : lastDays(14, minuteNow);
  const windowed = useWindowSessions(dayWindow, recent, ledger.kind === "days");
  const all = useAllSessions(ledger.kind === "all");

  const hideDeleted = (list: PomodoroSession[] | undefined) =>
    (list ?? []).filter(s => !sessionDeletes.pending.has(s.id));
  const recentVisible = useMemo(
    () => hideDeleted(recent.sessions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [recent.sessions, sessionDeletes.pending]
  );
  const windowVisible = useMemo(
    () => hideDeleted(windowed.sessions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowed.sessions, sessionDeletes.pending]
  );
  const allVisible = useMemo(
    () => hideDeleted(all.sessions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all.sessions, sessionDeletes.pending]
  );
  const recentDays = useMemo(() => groupByDay(recentVisible), [recentVisible]);
  const windowDaysMap = useMemo(() => groupByDay(windowVisible), [windowVisible]);
  const allDays = useMemo(() => groupByDay(allVisible), [allVisible]);
  const todaySessions = recentDays.get(today) ?? [];
  const streak = streakDays(recentVisible, minuteNow);

  // 选中日滑出窗口（换窗口 / 跨零点）时落到窗口最新的一天
  useEffect(() => {
    if (ledger.kind !== "days") return;
    if (selectedDay > dayWindow.to || selectedDay < dayWindow.from) setSelectedDay(dayWindow.to);
  }, [ledger.kind, selectedDay, dayWindow.from, dayWindow.to]);

  const openWindow = (window: DayWindow, key: QuickKey | null) => {
    setLedger({ kind: "days", key, manual: window });
    setSelectedDay(day => (day >= window.from && day <= window.to ? day : window.to));
  };
  const jumpToDay = (day: number) => {
    const length = ledger.kind === "days" ? Math.min(30, windowDays(dayWindow)) : 14;
    const window = windowAround(day, Math.max(7, length), minuteNow);
    setLedger({ kind: "days", key: lastDaysKey(window, minuteNow), manual: window });
    setSelectedDay(day);
    setDetailOpen(true);
    setOpenPresetId(null);
  };
  // 点已打开的那天 = 收起抽屉
  const toggleDay = (day: number) => {
    setDetailOpen(open => !(open && day === selectedDay));
    setSelectedDay(day);
    setOpenPresetId(null);
  };
  // 点已打开的预设 = 收起抽屉
  const togglePreset = (preset: PomodoroPreset) => {
    setOpenPresetId(id => (id === preset.id ? null : preset.id));
    setDetailOpen(false);
  };

  if (presets.loading || recent.loading) return <Loading />;

  const activePresets = presets.active;
  const archivedPresets = presets.archived.filter(p => !presetDeletes.pending.has(p.id));
  // 只在未归档预设里找：别处归档了打开中的预设，抽屉随之关闭
  const openPreset = activePresets.find(p => p.id === openPresetId) ?? null;
  const openPresetSessions = openPreset
    ? recentVisible.filter(s => s.presetId === openPreset.id)
    : [];
  const liveName = live ? (presets.byId.get(live.presetId)?.name ?? pomoText("ui.focus2")) : "";

  const submitPreset = (draft: PresetDraft) =>
    editor?.preset
      ? mutations
          .updatePreset(editor.preset.id, draft)
          .then(() => toast.success(pomoText("ui.presetSaved")))
      : mutations
          .createPreset(draft)
          .then(() =>
            toast.success(pomoText("feedback.presetCreated", { name: pomoValue(draft.name) }))
          );

  const archivePreset = (preset: PomodoroPreset) => {
    if (live?.presetId === preset.id) {
      toast.info(pomoText("ui.aPresetInUseCannotBeArchived"));
      return false;
    }
    void mutations.setArchived(preset.id, true).then(() =>
      toast.success(pomoText("feedback.presetArchived", { name: pomoValue(preset.name) }), {
        action: {
          get label() {
            return pomoText("ui.undo");
          },
          onClick: () => void mutations.setArchived(preset.id, false),
        },
      })
    );
    return true;
  };

  const rangeNav = (
    <RangeNav
      window={dayWindow}
      quickKey={ledger.kind === "days" ? (ledger.key ?? lastDaysKey(dayWindow, minuteNow)) : null}
      now={minuteNow}
      earliest={earliest}
      all={ledger.kind === "all"}
      onChange={openWindow}
      onPickAll={() => setLedger({ kind: "all" })}
      onJumpToDay={jumpToDay}
      onToday={() => {
        const length = Math.min(30, windowDays(dayWindow));
        const window = lastDays(length, minuteNow);
        openWindow(window, lastDaysKey(window, minuteNow));
        setSelectedDay(today);
      }}
    />
  );

  const toggleHighlight = (id: number) => setHighlight(h => (h === id ? null : id));

  const deleteSession = (session: PomodoroSession) =>
    sessionDeletes.schedule(session.id, pomoText("ui.oneRecordDeleted"));

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
      {/* 一整张纸：工具栏与控制条固定在纸顶，账本与明细在纸内各自滚动（同 Skill 页） */}
      <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-none flex-col px-8 pt-5">
          <div className="mb-3 flex h-10 flex-none items-center gap-3">
            <h1 className="text-tau-title-lg shrink-0 font-semibold tracking-[-0.01em] whitespace-nowrap">
              {pomoText("ui.focus")}
            </h1>
            <span className="text-ink-2 text-tau-meta w-0 flex-1 truncate whitespace-nowrap tabular-nums">
              {pomoText("ui.today")}{" "}
              <b className="text-ink-1 font-semibold">{todaySessions.length}</b>{" "}
              {pomoText("unit.count", { count: todaySessions.length })}
              <span className="text-ink-3 mx-2">·</span>
              <b className="text-ink-1 font-semibold">{formatDuration(sumFocus(todaySessions))}</b>
              {streak > 0 && (
                <>
                  <span className="text-ink-3 mx-2">·</span>
                  {pomoText("ui.streak")}{" "}
                  <b className="text-ink-1 font-semibold">
                    {streak >= WINDOW_DAYS ? `${WINDOW_DAYS}+` : streak}
                  </b>{" "}
                  {pomoText("unit.days", { count: streak })}
                </>
              )}
            </span>
            <Menu
              align="end"
              trigger={
                <IconButton
                  aria-label={pomoText("ui.archivedPresets")}
                  title={pomoText("ui.archivedPresets")}
                >
                  <Archive className="size-4" strokeWidth={1.75} />
                </IconButton>
              }
            >
              {archivedPresets.length === 0 ? (
                <Menu.Item disabled>{pomoText("ui.noArchivedPresets")}</Menu.Item>
              ) : (
                archivedPresets.map(preset => (
                  <Menu.Submenu
                    key={preset.id}
                    label={preset.name}
                    icon={<PresetDot presetId={preset.id} />}
                  >
                    <Menu.Item
                      icon={<ArchiveRestore className="size-[15px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        void mutations
                          .setArchived(preset.id, false)
                          .then(() =>
                            toast.success(
                              pomoText("feedback.presetRestored", { name: pomoValue(preset.name) })
                            )
                          )
                      }
                    >
                      {pomoText("ui.restore2")}
                    </Menu.Item>
                    <Menu.Separator />
                    <Menu.Item
                      danger
                      icon={<Trash2 className="size-[15px]" strokeWidth={1.75} />}
                      onSelect={() =>
                        presetDeletes.schedule(
                          preset.id,
                          pomoText("feedback.presetDeleted", {
                            name: pomoValue(preset.name),
                          })
                        )
                      }
                    >
                      {pomoText("ui.delete")}
                    </Menu.Item>
                  </Menu.Submenu>
                ))
              )}
            </Menu>
            <Button
              variant="primary"
              size="sm"
              icon={Plus}
              className="shrink-0 whitespace-nowrap"
              onClick={e => setEditor({ preset: null, anchor: e.currentTarget })}
            >
              {pomoText("ui.newPreset")}
            </Button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[clamp(280px,26%,352px)_minmax(0,1fr)]">
          {/* 左栏不画分隔线：靠留白与账本分开 */}
          <FocusRail
            presets={activePresets}
            session={live}
            timing={timing}
            presetName={liveName}
            openPresetId={openPresetId}
            bind={pendingBind}
            onBind={setPendingBind}
            onStart={startPreset}
            onOpen={togglePreset}
            onCreate={anchor => setEditor({ preset: null, anchor })}
            onEdit={(preset, anchor) => setEditor({ preset, anchor })}
            onArchive={archivePreset}
            onReorder={ids =>
              void mutations.reorder(ids).catch(() => toast.error(pomoText("ui.couldNotReorder")))
            }
          />
          <div className="relative grid min-h-0 grid-cols-1 grid-rows-[minmax(0,1fr)]">
            {ledger.kind === "days" ? (
              <Ledger
                window={dayWindow}
                nav={rangeNav}
                now={now}
                days={windowDaysMap}
                presetsById={presets.byId}
                live={live}
                selectedDay={detailOpen ? selectedDay : null}
                onSelectDay={toggleDay}
                highlight={highlight}
                onToggleHighlight={toggleHighlight}
                onOpenSession={(session, anchor) => setPeek({ session, anchor })}
              />
            ) : (
              <section className="flex min-h-0 flex-col pt-4 pr-2 pb-4 pl-8">
                <LedgerHeader
                  title={pomoText("ui.focusLedger")}
                  nav={rangeNav}
                  summary={pomoText("summary.sessionsHours", {
                    count: pomoValue(allVisible.length),
                    hours: pomoValue(Math.round(sumFocus(allVisible) / HOUR_MS)),
                  })}
                />
                {all.loading ? (
                  <Loading />
                ) : (
                  <AllOverview
                    sessions={allVisible}
                    now={minuteNow}
                    presetsById={presets.byId}
                    highlight={highlight}
                    selectedDay={selectedDay}
                    onJumpToDay={jumpToDay}
                    onOpenWindow={openWindow}
                  />
                )}
                <PresetLegend
                  sessions={allVisible}
                  presetsById={presets.byId}
                  highlight={highlight}
                  onToggle={toggleHighlight}
                  hint={pomoText("ui.selectADayToOpenItSelectAYear")}
                />
              </section>
            )}
            <DayDrawer
              dayStart={detailOpen ? selectedDay : null}
              now={now}
              sessions={
                (ledger.kind === "all" ? allDays : windowDaysMap).get(selectedDay) ??
                recentDays.get(selectedDay) ??
                []
              }
              presetsById={presets.byId}
              live={selectedDay === today ? live : null}
              liveTiming={selectedDay === today ? timing : null}
              onClose={() => setDetailOpen(false)}
              onEditFocus={(session, anchor) => setFocusEdit({ session, anchor })}
              onDelete={deleteSession}
            />
            <PresetDrawer
              preset={openPreset}
              now={now}
              sessions={openPresetSessions}
              live={live}
              liveTiming={timing}
              onClose={() => setOpenPresetId(null)}
              onStart={startPreset}
              onEdit={(preset, anchor) => setEditor({ preset, anchor })}
              onArchive={preset => {
                if (archivePreset(preset)) setOpenPresetId(null);
              }}
              onEditFocus={(session, anchor) => setFocusEdit({ session, anchor })}
              onDelete={deleteSession}
            />
          </div>
        </div>
      </div>

      <PresetEditorPopover
        preset={editor?.preset ?? null}
        anchor={editor?.anchor ?? null}
        open={editor !== null}
        onOpenChange={open => !open && setEditor(null)}
        placement={
          !editor?.preset || editor.anchor.closest("[data-preset-chip]") === null
            ? "bottom-end"
            : "right-start"
        }
        onSubmit={submitPreset}
      />
      <FocusEditorPopover
        session={focusEdit?.session ?? null}
        anchor={focusEdit?.anchor ?? null}
        onClose={() => setFocusEdit(null)}
        onSubmit={(session, focusMs) => mutations.updateFocus(session.id, focusMs)}
      />
      <SessionPeekPopover
        session={peek?.session ?? null}
        anchor={peek?.anchor ?? null}
        now={now}
        preset={peek ? presets.byId.get(peek.session.presetId) : undefined}
        onClose={() => setPeek(null)}
        onEditFocus={(session, anchor) => setFocusEdit({ session, anchor })}
        onDelete={deleteSession}
        onOpenBinding={openBinding}
      />
    </div>
  );
}
