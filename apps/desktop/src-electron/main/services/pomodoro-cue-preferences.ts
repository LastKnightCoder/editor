import { app } from "electron";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import log from "electron-log";
import type { PomodoroCueSettings, PomodoroCueSound } from "@/types/pomodoro";

/** 番茄阶段提示音：本机偏好，不随资料库同步。 */

const SOUNDS: readonly PomodoroCueSound[] = [null, "woodblock", "chime", "bell", "drop", "tap"];
const DEFAULTS: PomodoroCueSettings = { sound: "woodblock", volume: 70 };

let settings: PomodoroCueSettings = { ...DEFAULTS };
let loaded: Promise<void> | undefined;
let pending: Promise<unknown> = Promise.resolve();

const filename = () => path.join(app.getPath("userData"), "pomodoro-cue.json");

function validate(value: Partial<PomodoroCueSettings>): Partial<PomodoroCueSettings> {
  if (value.sound !== undefined && !SOUNDS.includes(value.sound)) throw new Error("提示音无效");
  if (
    value.volume !== undefined &&
    (typeof value.volume !== "number" || !Number.isFinite(value.volume))
  )
    throw new Error("提示音音量无效");
  return {
    ...(value.sound !== undefined ? { sound: value.sound } : {}),
    ...(value.volume !== undefined
      ? { volume: Math.min(100, Math.max(0, Math.round(value.volume))) }
      : {}),
  };
}

export function loadPomodoroCue(): Promise<void> {
  return (loaded ??= readFile(filename(), "utf8")
    .then(raw => {
      const value = JSON.parse(raw);
      if (value.version !== 1) throw new Error("提示音设置版本无效");
      settings = { ...DEFAULTS, ...validate(value) };
    })
    .catch(error => {
      // 文件损坏时退回默认值，下次保存覆盖；只有缺文件属于正常首启
      if (error.code !== "ENOENT") log.warn("[pomodoro] 提示音设置读取失败，按默认处理", error);
    }));
}

export const pomodoroCue = (): PomodoroCueSettings => settings;

export function updatePomodoroCue(
  patch: Partial<PomodoroCueSettings>
): Promise<PomodoroCueSettings> {
  const operation = pending.then(async () => {
    await loadPomodoroCue();
    const next = { ...settings, ...validate(patch) };
    const temporary = filename() + "." + randomUUID() + ".tmp";
    await mkdir(path.dirname(filename()), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify({ version: 1, ...next }), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporary, filename());
      settings = next;
    } finally {
      await rm(temporary, { force: true });
    }
    return settings;
  });
  pending = operation.catch(() => undefined);
  return operation;
}
