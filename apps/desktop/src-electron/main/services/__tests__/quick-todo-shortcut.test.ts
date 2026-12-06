// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

const state = vi.hoisted(() => ({
  directory: "",
  occupied: new Set<string>(),
  bindings: new Map<string, () => void>(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => state.directory },
  globalShortcut: {
    register: (combo: string, action: () => void) => {
      if (state.occupied.has(combo) || state.bindings.has(combo)) return false;
      state.bindings.set(combo, action);
      return true;
    },
    unregister: (combo: string) => state.bindings.delete(combo),
  },
}));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));

beforeEach(async () => {
  vi.resetModules();
  state.occupied.clear();
  state.bindings.clear();
  state.directory = await mkdtemp(path.join(tmpdir(), "tau-quick-todo-shortcut-"));
});
afterEach(async () => {
  await rm(state.directory, { recursive: true, force: true });
});

it("被占用时公开不可用状态，改绑后持久化并在重启后继续使用", async () => {
  state.occupied.add("CommandOrControl+Alt+T");
  const service = await import("../quick-todo-shortcut");
  const action = vi.fn();
  await service.initializeQuickTodoShortcut(action);
  expect(service.quickTodoShortcutSnapshot().registered).toBe(false);
  const saved = await service.updateQuickTodoShortcut("Mod+Alt+Y");
  state.bindings.get("CommandOrControl+Alt+Y")?.();
  expect(action).toHaveBeenCalledOnce();
  expect(
    JSON.parse(await readFile(path.join(state.directory, "quick-todo-shortcut.json"), "utf8"))
  ).toBe(saved.combo);
  state.bindings.clear();
  vi.resetModules();
  const restarted = await import("../quick-todo-shortcut");
  await restarted.initializeQuickTodoShortcut(action);
  expect(restarted.quickTodoShortcutSnapshot()).toEqual(saved);
});

it("新组合被占用或保存失败时保留原绑定，失败后仍可安全重试", async () => {
  const service = await import("../quick-todo-shortcut");
  let calls = 0;
  await service.initializeQuickTodoShortcut(() => calls++);
  const before = service.quickTodoShortcutSnapshot();
  state.occupied.add("CommandOrControl+Alt+Y");
  await expect(service.updateQuickTodoShortcut("Mod+Alt+Y")).rejects.toThrow("UNAVAILABLE");
  expect(service.quickTodoShortcutSnapshot()).toEqual(before);
  state.occupied.clear();
  const target = path.join(state.directory, "quick-todo-shortcut.json");
  await mkdir(target);
  await expect(service.updateQuickTodoShortcut("Mod+Alt+Y")).rejects.toThrow();
  state.bindings.get("CommandOrControl+Alt+T")?.();
  expect(calls).toBe(1);
  expect(state.bindings.has("CommandOrControl+Alt+Y")).toBe(false);
  await rm(target, { recursive: true });
  expect((await service.updateQuickTodoShortcut("Mod+Alt+Y")).registered).toBe(true);
});
