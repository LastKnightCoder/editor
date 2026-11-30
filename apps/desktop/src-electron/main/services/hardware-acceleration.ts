import { app } from "electron";
import log from "electron-log";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { HardwareAccelerationPreferences } from "@/commands/contracts/hardware-acceleration";

let enabled = true;
let startupEnabled: boolean | undefined;
let pending: Promise<unknown> = Promise.resolve();
const filename = () => path.join(app.getPath("userData"), "hardware-acceleration.json");

// 必须在 ready 前同步读取，异步设置初始化完成时已无法切换渲染后端。
export function initializeHardwareAcceleration() {
  if (startupEnabled !== undefined) return;
  try {
    const value: unknown = JSON.parse(readFileSync(filename(), "utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      !("version" in value) ||
      value.version !== 1 ||
      !("enabled" in value) ||
      typeof value.enabled !== "boolean"
    )
      throw new Error("硬件加速设置无效");
    enabled = value.enabled;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      log.warn("[graphics] 读取硬件加速设置失败，使用默认设置", error);
  }
  startupEnabled = enabled;
  if (!enabled) app.disableHardwareAcceleration();
  log.info("[graphics] 硬件加速启动偏好", { enabled });
}

export function hardwareAccelerationSnapshot(): HardwareAccelerationPreferences {
  if (startupEnabled === undefined) throw new Error("硬件加速设置尚未初始化");
  return { enabled, restartRequired: enabled !== startupEnabled };
}

export function updateHardwareAcceleration(value: boolean) {
  const operation = pending.then(async () => {
    if (typeof value !== "boolean") throw new Error("硬件加速设置无效");
    hardwareAccelerationSnapshot();
    const target = filename();
    const temporary = target + "." + randomUUID() + ".tmp";
    await mkdir(path.dirname(target), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, enabled: value }), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporary, target);
      enabled = value;
    } finally {
      await rm(temporary, { force: true });
    }
    return hardwareAccelerationSnapshot();
  });
  pending = operation.catch(() => undefined);
  return operation;
}
