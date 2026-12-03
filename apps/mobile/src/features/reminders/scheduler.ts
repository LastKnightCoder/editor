/**
 * 提醒排期：从库里取即将到来的提醒，连同进行中的倒计时番茄（循环番茄每个阶段一条），
 * 整体替换系统里的排期。
 * 触发：启动、回到前台、影响提醒的写命令之后（合并抖动）。iOS 最多保留 64 条待送达通知，
 * 只排最近的 50 条；Android 不设系统上限，排 14 天内最多 200 条。
 */
import { mobileI18n } from "../../services/i18n";
import {
  notificationSnapshot,
  notificationEntryUi,
  notificationChannelUi,
} from "./notification.i18n";
import { reminderBody, reminderDetail } from "@tau/shared/reminders";
import * as tauri from "../../services/tauri";
import type { PomodoroSession } from "../../types";
import { computeElapsedMs, upcomingPhaseEnds } from "../pomodoro/timer";
import {
  isNativeNotifyAvailable,
  notifySchedule,
  type NotifyEntry,
  type NotifyState,
} from "./native";
import { readReminderSettings } from "./settings";

const WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent);

function toNotifyEntry(item: tauri.UpcomingReminder, now: number, locale: string): NotifyEntry {
  // 文档待办与日程在文案上同属「到点提醒」，日程以外都按待办口径书写
  const shape = {
    kind: item.kind === "event" ? ("event" as const) : ("todo" as const),
    anchor: item.anchor,
    allDay: item.allDay,
    end: item.endAt,
  };
  return {
    key: item.key,
    owner: item.owner,
    kind: item.kind,
    ownerId: item.ownerId,
    title: item.title,
    body: reminderBody({ ...shape, remindAt: item.remindAt }, { locale }),
    detail: reminderDetail({ ...shape, now }, { locale }),
    // 周期实例要按当次打卡，文档待办要改正文：通知上都不直接「完成」
    actions: item.kind === "todo" && !item.recurring ? "complete" : "ack",
    at: item.remindAt,
  };
}

/** 循环番茄的每个阶段到点都排一条：自动接续时排到整组结束，等确认时只排当前阶段 */
function cycleEntries(session: PomodoroSession, now: number, locale: string) {
  const cycle = session.cycle;
  if (!cycle) return [];
  const { t } = notificationSnapshot(locale);
  const minutes = (ms: number) => Math.round(ms / 60_000);
  return upcomingPhaseEnds(session, now).map((end): NotifyEntry => {
    let title: string;
    if (!end.to) title = t("pomodoro.cycleDone", { count: cycle.rounds });
    else if (end.from !== "focus") title = t("pomodoro.focusNext", { round: end.to.round });
    else
      title = t(end.to.phase === "long-break" ? "pomodoro.longBreakNext" : "pomodoro.breakNext", {
        round: end.round,
        count: minutes(end.to.phase === "long-break" ? cycle.longBreakMs : cycle.breakMs),
      });
    const waiting = !cycle.autoAdvance && end.to;
    return {
      key: `pomodoro:${cycle.cycleId}:${end.at}`,
      owner: `pomodoro:${cycle.cycleId}`,
      kind: "pomodoro",
      ownerId: cycle.cycleId,
      title,
      body: waiting ? t("pomodoro.tapToContinue") : "",
      detail: "",
      actions: "none",
      at: end.at,
    };
  });
}

/** 进行中的倒计时番茄：到点时提醒（应用在后台时页面计时器不会走，靠系统通知） */
async function pomodoroEntries(now: number, locale: string): Promise<NotifyEntry[]> {
  const session = await tauri.pomodoroGetActiveSession();
  if (session?.cycle) return cycleEntries(session, now, locale);
  if (!session || session.status !== "running" || !session.expectedMs) return [];
  const at = now + session.expectedMs - computeElapsedMs(session, now);
  if (at <= now) return [];
  const minutes = Math.round(session.expectedMs / 60_000);
  const { t } = notificationSnapshot(locale);
  return [
    {
      key: `pomodoro:${session.id}`,
      owner: `pomodoro:${session.id}`,
      kind: "pomodoro",
      ownerId: session.id,
      title: t("pomodoro.title"),
      body: t("pomodoro.body", { count: minutes }),
      detail: "",
      actions: "none",
      at,
    },
  ];
}

let running: Promise<NotifyState | null> | null = null;
let again = false;

async function run(reason: string): Promise<NotifyState | null> {
  const now = Date.now();
  console.info("[reminders] resync-start", { reason, visibility: document.visibilityState });
  const locale = mobileI18n.getSnapshot();
  const limit = isIOS() ? 50 : 200;
  const [upcoming, pomodoro] = await Promise.all([
    tauri.reminderUpcoming(now, now + WINDOW_MS, limit),
    pomodoroEntries(now, locale).catch(error => {
      console.warn("[reminders] pomodoro-entries-failed", error);
      return [];
    }),
  ]);
  // 番茄阶段排在前面，iOS 名额不够时先挤掉最远的提醒
  const items = [
    ...pomodoro,
    ...upcoming.items.map(item => toNotifyEntry(item, now, locale)),
  ].slice(0, limit);
  const snoozeMinutes = readReminderSettings().snoozeMinutes;
  console.info("[reminders] schedule-request", {
    reason,
    count: items.length,
    pomodoro: pomodoro.map(entry => ({ key: entry.key, at: entry.at })),
  });
  const state = await notifySchedule(
    items.map(entry => ({ ...entry, ui: notificationEntryUi(entry, locale, snoozeMinutes) })),
    upcoming.owners,
    snoozeMinutes,
    notificationChannelUi(locale)
  );
  console.info("[reminders] schedule-result", {
    reason,
    notifications: state.notifications,
    exactAlarm: state.exactAlarm,
    pending: state.pending,
  });
  return state;
}

/** 重排一次；进行中再次请求时排在其后合并为一次 */
export function resyncReminders(reason = "manual"): Promise<NotifyState | null> {
  if (!isNativeNotifyAvailable()) return Promise.resolve(null);
  if (running) {
    again = true;
    return running;
  }
  running = run(reason)
    .catch(error => {
      console.warn("提醒排期失败:", error);
      return null;
    })
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        void resyncReminders("merged");
      }
    });
  return running;
}

let timer: ReturnType<typeof setTimeout> | undefined;

/** 写命令后调用：连续写入（含正文自动保存）合并为一次重排 */
export function scheduleResync() {
  clearTimeout(timer);
  timer = setTimeout(() => void resyncReminders("source-change"), 1500);
}
