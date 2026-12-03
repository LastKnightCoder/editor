import { expect, it, vi } from "vitest";
import { setupConsoleLogger } from "../../../utils/console-logger";
import { notifyPermissionState } from "../native";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, addPluginListener: vi.fn() }));

it("恢复前台集中回传的原生诊断完整写入统一日志", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const written: Array<{ level: string; message: string }> = [];
  const disconnect = setupConsoleLogger((level, message) => written.push({ level, message }));
  // 回传批次同时超过单秒条数与单条字数限制，必须保留每条原始时间和事件尾部。
  const diagnostics = Array.from({ length: 256 }, (_, index) => ({
    at: 20_000 + index,
    level: index % 17 === 0 ? "warn" : "info",
    message: `alarm-received key=pomodoro:${index} ${"x".repeat(350)} end=${index}`,
  }));
  invoke.mockResolvedValue({
    notifications: "granted",
    exactAlarm: "granted",
    pending: 0,
    diagnostics,
  });
  try {
    await notifyPermissionState();
    for (const entry of diagnostics) {
      const messages = written
        .filter(record => record.level === entry.level)
        .map(record => record.message)
        .join("\n");
      expect(messages).toContain(`occurred_at=${entry.at} ${entry.message}`);
    }
  } finally {
    disconnect?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
