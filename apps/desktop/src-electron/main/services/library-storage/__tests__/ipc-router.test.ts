// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import type { ipcMain, IpcMainInvokeEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LibraryRegistry } from "../registry";
import { LibraryExecutionContext } from "../context";
import { LibraryIpcRouter } from "../ipc-router";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

let root: string;
let registry: LibraryRegistry;
let execution: LibraryExecutionContext;
let a: LibraryLocation, b: LibraryLocation;
let windowName: string;
let ensure: (name: string) => Promise<void>;
let router: LibraryIpcRouter;
const handlers = new Map<string, Parameters<typeof ipcMain.handle>[1]>();
const event = {} as IpcMainInvokeEvent;
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(done => {
    release = done;
  });
  return { promise, release };
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-ipc-"));
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "legacy"),
  });
  const create = async (name: string) => {
    const directory = path.join(root, name);
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, name + ".db"), "fixture");
    await fs.writeFile(
      path.join(directory, "library.json"),
      JSON.stringify({ format: "tau-library", version: 1, id: randomUUID(), name: name + ".db" })
    );
    return registry.registerDirectory(directory);
  };
  a = await create("A");
  b = await create("B");
  windowName = a.name;
  execution = new LibraryExecutionContext(registry);
  ensure = async () => undefined;
  router = new LibraryIpcRouter({
    handle(channel, handler) {
      if (handlers.has(channel)) throw new Error("Electron duplicate channel");
      handlers.set(channel, handler);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
    libraryForEvent(_event, raw) {
      const scope = raw as { toolDatabaseName?: string; toolLibraryLocation?: string } | undefined;
      return registry.location(scope?.toolDatabaseName ?? windowName, scope?.toolLibraryLocation)
        .name;
    },
    assertCurrent() {
      execution.paths();
    },
    ensureLibrary: name => ensure(name),
    run: (name, task) => execution.run(name, registry.location(name).locationId, task),
  });
});
afterEach(async () => {
  router.dispose();
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-ipc-/);
  await fs.rm(root, { recursive: true, force: true });
});
const invoke = (channel: string, ...args: unknown[]) => {
  const handler = handlers.get(channel);
  if (!handler) throw new Error("Missing channel");
  return handler(event, ...args);
};

describe("共享IPC通道的资料库分派", () => {
  it("同名通道只注册一次，各窗口进入自己的存储，释放A不移除B的通道", async () => {
    const left = router.forLibrary(a.name),
      right = router.forLibrary(b.name);
    left.handle("read-resource", () => execution.paths().resources);
    right.handle("read-resource", () => execution.paths().resources);
    expect(await invoke("read-resource")).toBe(path.join(a.root, "resources"));
    windowName = b.name;
    expect(await invoke("read-resource")).toBe(path.join(b.root, "resources"));
    left.removeHandler("read-resource");
    expect(await invoke("read-resource")).toBe(path.join(b.root, "resources"));
    windowName = a.name;
    await expect(invoke("read-resource")).rejects.toThrow(/初始化/);
  });

  it("异步初始化期间切窗所属库，未捕获身份的旧请求被拒绝", async () => {
    const entered = gate(),
      release = gate();
    let called = false;
    router.forLibrary(a.name).handle("mutate", () => {
      called = true;
    });
    ensure = async () => {
      entered.release();
      await release.promise;
    };
    const pending = invoke("mutate");
    await entered.promise;
    windowName = b.name;
    release.release();
    await expect(pending).rejects.toThrow(/已经改变/);
    expect(called).toBe(false);
  });

  it("显式捕获A的任务等待切B后仍属于A，元数据不作为业务参数传入", async () => {
    const entered = gate(),
      release = gate();
    router.forLibrary(a.name).handle("mutate", (_event, value, ...args) => ({
      root: execution.paths().location.root,
      value,
      rest: args,
    }));
    ensure = async () => {
      entered.release();
      await release.promise;
    };
    const pending = invoke("mutate", "payload", {
      toolDatabaseName: a.name,
      toolLibraryLocation: a.locationId,
    });
    await entered.promise;
    windowName = b.name;
    release.release();
    expect(await pending).toEqual({ root: a.root, value: "payload", rest: [] });
  });

  it("同库在初始化等待时迁址，旧运行时不能收到写入", async () => {
    const entered = gate(),
      release = gate();
    let called = false;
    router.forLibrary(a.name).handle("mutate", () => {
      called = true;
    });
    ensure = async () => {
      entered.release();
      await release.promise;
    };
    const pending = invoke("mutate");
    await entered.promise;
    const target = path.join(root, "new-A");
    await fs.cp(a.root, target, { recursive: true });
    await registry.commitMove(a.name, a.locationId, target, randomUUID());
    release.release();
    await expect(pending).rejects.toMatchObject({ code: "stale-location" });
    expect(called).toBe(false);
  });
});
