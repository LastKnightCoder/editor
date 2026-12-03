/**
 * 安卓番茄钟实时横幅同步：从 Rust 读取权威活动快照并推给原生前台服务。
 * 并发调用合并为尾随一次，保证快速连续点击（开始 -> 暂停 -> 结束）最终态一致。
 */
import { mobileI18n } from "../../services/i18n";
import * as tauri from "../../services/tauri";
import { isNativeNotifyAvailable, notifySyncPomodoroLive } from "./native";
import { pomodoroLiveUi } from "./notification.i18n";

export const POMODORO_LIVE_TAP_KEY = "pomodoro:live";

export const isAndroidPlatform = () =>
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

let running: Promise<void> | null = null;
let again = false;

async function run(reason: string): Promise<void> {
  if (typeof tauri.pomodoroGetLiveSnapshot !== "function") return;
  const locale = mobileI18n.getSnapshot();
  const snapshot = await tauri.pomodoroGetLiveSnapshot();
  await notifySyncPomodoroLive(snapshot, pomodoroLiveUi(locale));
  console.info("[pomodoro-live] synced", {
    reason,
    active: Boolean(snapshot),
    status: snapshot?.status ?? null,
    phase: snapshot?.phase ?? null,
  });
}

export function syncPomodoroLive(reason = "manual"): Promise<void> {
  if (!isNativeNotifyAvailable() || !isAndroidPlatform()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = run(reason)
    .catch(error => {
      console.warn("同步番茄实时横幅失败:", error);
    })
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        void syncPomodoroLive("merged");
      }
    });
  return running;
}
