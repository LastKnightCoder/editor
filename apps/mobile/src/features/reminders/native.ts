/**
 * 本地提醒原生插件（`plugin:local-notify`）的前端封装：iOS 走 UNUserNotificationCenter，
 * Android 走 AlarmManager + 系统通知（状态栏图标为 Tau 标志剪影）。
 * 种类：todo / event / doc（正文待办）/ pomodoro（倒计时结束）。
 */
import { addPluginListener, invoke } from "@tauri-apps/api/core";
import type { PomodoroLiveSnapshot } from "../../services/tauri";

export type PermissionValue = "granted" | "denied" | "prompt";

export interface NotifyState {
  notifications: PermissionValue;
  /** Android「闹钟和提醒」授权；未授权时提醒可能延后几分钟。iOS 恒为 granted */
  exactAlarm: PermissionValue;
  /** 已排进系统的提醒数 */
  pending: number;
}

interface NativeDiagnostic {
  at: number;
  level: "info" | "warn";
  message: string;
}

interface NativeDiagnostics {
  diagnostics?: NativeDiagnostic[];
}

function reportDiagnostics<T extends NativeDiagnostics>(result: T): T {
  // 原生积累的事件分批上报，避免恢复时撞上 console 的单秒限流和单条长度上限。
  for (const level of ["info", "warn"] as const) {
    let batch = "";
    for (const entry of result.diagnostics ?? []) {
      if (entry.level !== level) continue;
      const line = `occurred_at=${entry.at} ${entry.message}\n`;
      if (batch.length + line.length > 3500 && batch) {
        console[level]("[local-notify]\n" + batch);
        batch = "";
      }
      batch += line;
    }
    if (batch) console[level]("[local-notify]\n" + batch);
  }
  return result;
}

export interface NotifyUi {
  locale: string;
  /** 显示与类别快照；实际稍后排期仍读取原生偏好。 */
  snoozeMinutes: number;
  kindLabel: string;
  completeLabel: string;
  ackLabel: string;
  snoozeLabel: string;
  snoozedBody: string;
}

export type NotifyUiChannels = Record<
  "todo" | "event" | "pomodoro",
  { name: string; description: string }
>;

export interface PomodoroLiveUi {
  locale: string;
  channelName: string;
  channelDescription: string;
  focusLabel: string;
  breakLabel: string;
  longBreakLabel: string;
  pausedLabel: string;
  waitingBreakLabel: string;
  waitingLongBreakLabel: string;
  waitingFocusTemplate: string;
  pauseAction: string;
  resumeAction: string;
  skipBreakAction: string;
  advanceAction: string;
  stopAction: string;
  kindLabel: string;
  singleDoneTitle: string;
  singleDoneBodyTemplate: string;
  breakNextTemplate: string;
  longBreakNextTemplate: string;
  focusNextTemplate: string;
  cycleDoneTemplate: string;
  tapToContinue: string;
}

/** 交给系统排期的一条提醒：body 带倒计时，detail 是稍后提醒时复用的时间描述 */
export interface NotifyEntry {
  key: string;
  owner: string;
  kind: "todo" | "event" | "doc" | "pomodoro";
  ownerId: number;
  title: string;
  body: string;
  detail: string;
  /** 通知按钮：complete =「完成 / 稍后」，ack =「知道了 / 稍后」，none = 无按钮 */
  actions: "complete" | "ack" | "none";
  at: number;
  ui?: NotifyUi;
}

export interface NotifyAction {
  /** tap = 点通知本体；done = 待办「完成」 */
  action: "tap" | "done";
  key: string;
  owner: string;
}

const command = (name: string) => `plugin:local-notify|${name}`;

export const isNativeNotifyAvailable = () =>
  Boolean((globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

export const notifyPermissionState = () =>
  invoke<NotifyState & NativeDiagnostics>(command("permission_state")).then(reportDiagnostics);
export const notifyRequestPermission = () =>
  invoke<NotifyState & NativeDiagnostics>(command("request_permission")).then(reportDiagnostics);
export const notifyOpenSettings = (target: "notifications" | "exactAlarm" = "notifications") =>
  invoke<void>(command("open_settings"), { target });
export const notifySchedule = (
  items: NotifyEntry[],
  owners: string[],
  snoozeMinutes: number,
  uiChannels?: NotifyUiChannels
) =>
  invoke<NotifyState & NativeDiagnostics>(command("schedule"), {
    items,
    owners,
    snoozeMinutes,
    ...(uiChannels ? { uiChannels } : {}),
  }).then(reportDiagnostics);
export const notifySnooze = (item: NotifyEntry) => invoke<void>(command("snooze"), { item });
export const notifyCancelOwner = (owner: string) =>
  invoke<void>(command("cancel_owner"), { owner });
export const notifySetForegroundBanner = (enabled: boolean) =>
  invoke<void>(command("set_foreground_banner"), { enabled });

/** 同步安卓进行中番茄的锁屏/通知栏常驻实时横幅；snapshot 为 null 时收起 */
export const notifySyncPomodoroLive = (snapshot: PomodoroLiveSnapshot | null, ui: PomodoroLiveUi) =>
  invoke<void>(command("sync_pomodoro_live"), { snapshot, ui });

/** 立即发出、不排期的通知归属（当前只有反馈回复）：动作队列里 owner 为此值时 key 即反馈 ID */
export const FEEDBACK_NOTIFY_OWNER = "feedback";

/** 立即发一条通知（反馈回复）；点开拉起应用，tap 动作经 notifyTakeActions 交给前端 */
export const notifyPost = (entry: {
  key: string;
  owner: string;
  /** Android 通知渠道的显示名（随语言变化会更新渠道名） */
  channelName: string;
  title: string;
  body: string;
}) => invoke<void>(command("post"), entry);

export async function notifyTakeActions(): Promise<NotifyAction[]> {
  const result = reportDiagnostics(
    await invoke<{ actions: NotifyAction[] } & NativeDiagnostics>(command("take_actions"))
  );
  return result.actions ?? [];
}

/** 原生有新动作入队时提醒前端来取（负载为空，以 notifyTakeActions 为准） */
export const onNotifyAction = (handler: () => void) =>
  addPluginListener("local-notify", "action", handler);

/** 应用在前台时到点的提醒（原生不发系统横幅，由前端展示） */
export const onNotifyDelivered = (handler: (entry: NotifyEntry) => void) =>
  addPluginListener<NotifyEntry>("local-notify", "delivered", handler);

/** 安卓实时横幅按钮或后台到期改变了番茄状态时提醒前端刷新查询 */
export const onNotifyPomodoroChanged = (handler: () => void) =>
  addPluginListener("local-notify", "pomodoroChanged", handler);
