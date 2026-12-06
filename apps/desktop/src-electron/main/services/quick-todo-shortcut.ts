import { app, globalShortcut } from "electron";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import log from "electron-log";
import {
  DEFAULT_QUICK_TODO_SHORTCUT,
  type QuickTodoShortcut,
} from "@/commands/contracts/quick-todo-shortcut";

let state: QuickTodoShortcut = { combo: DEFAULT_QUICK_TODO_SHORTCUT, registered: false };
let action: (() => void) | undefined;
let pending: Promise<unknown> = Promise.resolve();
const filename = () => path.join(app.getPath("userData"), "quick-todo-shortcut.json");
const accelerator = (combo: string) => combo.replace(/^Mod\+/, "CommandOrControl+");

function validate(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^Mod\+(?:(?:Alt|Shift)\+){0,2}(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(value) ||
    new Set(value.split("+")).size !== value.split("+").length
  ) {
    throw new Error("QUICK_TODO_SHORTCUT_INVALID: 快捷键需要主修饰键和字母、数字或功能键");
  }
  return value;
}

function register(combo: string) {
  if (!action) throw new Error("QUICK_TODO_SHORTCUT_NOT_READY: 快捷键尚未初始化");
  return globalShortcut.register(accelerator(combo), action);
}

export async function initializeQuickTodoShortcut(onInvoke: () => void) {
  action = onInvoke;
  try {
    const value: unknown = JSON.parse(await readFile(filename(), "utf8"));
    state.combo = validate(value);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      log.warn("读取快速待办快捷键失败，使用默认快捷键", error);
  }
  state.registered = register(state.combo);
  if (!state.registered) log.warn("快速待办快捷键已被占用", state.combo);
}

export const quickTodoShortcutSnapshot = (): QuickTodoShortcut => ({ ...state });

export function updateQuickTodoShortcut(value: string): Promise<QuickTodoShortcut> {
  const operation = pending.then(async () => {
    const combo = validate(value);
    if (combo === state.combo && state.registered) return quickTodoShortcutSnapshot();
    if (!register(combo)) throw new Error("QUICK_TODO_SHORTCUT_UNAVAILABLE: 快捷键已被占用");
    const temporary = filename() + "." + randomUUID() + ".tmp";
    try {
      await mkdir(path.dirname(filename()), { recursive: true });
      await writeFile(temporary, JSON.stringify(combo), { flag: "wx", mode: 0o600 });
      await rename(temporary, filename());
    } catch (error) {
      globalShortcut.unregister(accelerator(combo));
      throw error;
    } finally {
      await rm(temporary, { force: true });
    }
    if (state.registered && combo !== state.combo)
      globalShortcut.unregister(accelerator(state.combo));
    state = { combo, registered: true };
    return quickTodoShortcutSnapshot();
  });
  pending = operation.catch(() => undefined);
  return operation;
}
