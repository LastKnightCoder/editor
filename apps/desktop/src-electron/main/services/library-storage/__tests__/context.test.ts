// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LibraryRegistry } from "../registry";
import { LibraryExecutionContext } from "../context";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

let root: string;
let registry: LibraryRegistry;
let context: LibraryExecutionContext;
let a: LibraryLocation;
let b: LibraryLocation;

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => {
    open = resolve;
  });
  return { promise, open };
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-context-"));
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "app"),
  });
  context = new LibraryExecutionContext(registry);
  const create = async (name: string) => {
    const directory = path.join(root, name);
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, name + ".db"), "isolated");
    await fs.writeFile(
      path.join(directory, "library.json"),
      JSON.stringify({ format: "tau-library", version: 1, name: name + ".db", id: randomUUID() })
    );
    return registry.registerDirectory(directory);
  };
  a = await create("工作");
  b = await create("私人");
});

afterEach(async () => {
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-context-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("并发任务的库和位置代次隔离", () => {
  it("重启交接必须等待在途操作结束，暂停后新任务拒绝，失败恢复后两库都能继续", async () => {
    const entered = gate(),
      paused = gate();
    const running = context.run(a.name, a.locationId, async () => {
      entered.open();
      await paused.promise;
      return context.paths().location.name;
    });
    await entered.promise;
    expect(() => context.pauseForRestart()).toThrow();
    paused.open();
    expect(await running).toBe(a.name);
    const resume = context.pauseForRestart();
    expect(() => context.run(a.name, a.locationId, () => "unexpected")).toThrow();
    expect(() => context.run(b.name, b.locationId, () => "unexpected")).toThrow();
    resume();
    resume();
    expect(context.run(a.name, a.locationId, () => context.paths().location.name)).toBe(a.name);
    expect(context.run(b.name, b.locationId, () => context.paths().location.name)).toBe(b.name);
    await expect(
      context.run(a.name, a.locationId, async () => {
        throw new Error("failed operation");
      })
    ).rejects.toThrow("failed operation");
    context.pauseForRestart()();
  });
  it("A的任务异步等待时运行B，唤醒后仍写A且不留下全局上下文", async () => {
    const paused = gate();
    const entered = gate();
    const taskA = context.run(a.name, a.locationId, async () => {
      entered.open();
      await paused.promise;
      const paths = context.paths();
      await fs.mkdir(paths.resources);
      await fs.writeFile(path.join(paths.resources, "a.txt"), "来自A");
      return paths.database;
    });
    await entered.promise;
    const taskB = context.run(b.name, b.locationId, async () => {
      const paths = context.paths();
      await fs.mkdir(paths.resources);
      await fs.writeFile(path.join(paths.resources, "b.txt"), "来自B");
      return paths.database;
    });
    expect(await taskB).toBe(path.join(b.root, b.name));
    paused.open();
    expect(await taskA).toBe(path.join(a.root, a.name));
    expect(await fs.readdir(path.join(a.root, "resources"))).toEqual(["a.txt"]);
    expect(await fs.readdir(path.join(b.root, "resources"))).toEqual(["b.txt"]);
    expect(() => context.paths()).toThrow("缺少明确的数据库上下文");
  });

  it("迁移提交之后旧任务被拒绝，不能继续写源目录或冒用新位置", async () => {
    const paused = gate();
    const entered = gate();
    const task = context.run(a.name, a.locationId, async () => {
      entered.open();
      await paused.promise;
      return context.paths().resources;
    });
    await entered.promise;
    const next = path.join(root, "moved");
    await fs.cp(a.root, next, { recursive: true });
    const location = await registry.commitMove(a.name, a.locationId, next, "move-context");
    const rejected = expect(task).rejects.toMatchObject({ code: "stale-location" });
    paused.open();
    await rejected;
    expect(context.run(a.name, location.locationId, () => context.paths().resources)).toBe(
      path.join(next, "resources")
    );
    expect((await fs.readdir(a.root)).sort()).toEqual([a.name, "library.json"].sort());
  });

  it("独立事件回调显式绑定发起库，不能继承后来调用者的库", async () => {
    const callback = context.bind(a.name, a.locationId, (suffix: string) =>
      path.join(context.paths().resources, suffix)
    );
    expect(context.run(b.name, b.locationId, () => callback("same.png"))).toBe(
      path.join(a.root, "resources", "same.png")
    );
    expect(context.run(b.name, b.locationId, () => context.paths().database)).toBe(
      path.join(b.root, b.name)
    );
    expect(() => context.paths()).toThrow("缺少明确的数据库上下文");
  });
});
