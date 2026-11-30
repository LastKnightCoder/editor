// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import {
  libraryExecution,
  libraryRegistry,
  libraryRemoteMap,
} from "../../services/library-storage/host";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";
import images from "../remote-image-cache";
import audio from "../remote-audio-cache";
import video from "../remote-video-cache";

const state = vi.hoisted(() => ({
  root: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  run: (task: () => unknown) => task(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => path.join(state.root, "profile") },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      state.handlers.set(name, handler),
  },
}));
vi.mock("electron-log", () => ({ default: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../utils/PathUtil", () => ({
  default: {
    getAppDir: () => path.join(state.root, "legacy"),
    getHomeDir: () => os.homedir(),
  },
}));
vi.mock("../../services/library-storage/request", () => ({
  libraryRequestHandler:
    (handler: (...args: unknown[]) => unknown) =>
    (...args: unknown[]) =>
      state.run(() => handler(...args)),
}));
let location: LibraryLocation;
const url = "https://offline.test/old";
const call = (channel: string, ...args: unknown[]) => {
  const handler = state.handlers.get(channel);
  if (!handler) throw new Error("缓存通道未注册");
  return handler({}, ...args);
};
function gate() {
  let release!: () => void;
  return {
    promise: new Promise<void>(resolve => {
      release = resolve;
    }),
    release: () => release(),
  };
}
beforeEach(async () => {
  state.root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-remote-caches-"));
  const directory = path.join(state.root, "library");
  await fs.mkdir(path.join(directory, "remote-resources"), { recursive: true });
  await fs.writeFile(path.join(directory, "工作.db"), "isolated library fixture");
  await fs.writeFile(
    path.join(directory, "library.json"),
    JSON.stringify({
      format: "tau-library",
      version: 1,
      id: randomUUID(),
      name: "工作.db",
    })
  );
  location = await libraryRegistry.registerDirectory(directory);
  state.run = task => libraryExecution.run(location.name, location.locationId, task);
  state.handlers.clear();
  await images.init();
  await audio.init();
  await video.init();
  await fs.writeFile(path.join(directory, "remote-resources", "old.bin"), "old cached bytes");
  await fs.writeFile(path.join(directory, "remote-resources", "new.bin"), "new cached bytes");
  await libraryRemoteMap.remember(
    directory,
    url,
    path.join(directory, "remote-resources", "old.bin"),
    () => undefined
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(state.root)).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(state.root)).toMatch(/^tau-library-remote-caches-/);
  await fs.rm(state.root, { recursive: true, force: true });
});
async function seed(media: string) {
  await fs.writeFile(
    path.join(location.root, `remote-${media}-cache.json`),
    JSON.stringify({
      entries: {
        old: {
          id: "old",
          url,
          localPath: path.join(location.root, "remote-resources", "old.bin"),
          lastAccessed: "2026-01-01",
          createdAt: "2026-01-01",
        },
      },
    })
  );
}
describe.each(["image", "audio", "video"])("%s 缓存的生产入口", media => {
  it("整库重新定位后离线列出和删除当前文件，不丢弃已有缓存", async () => {
    await seed(media);
    const previous = location;
    const moved = path.join(state.root, "relocated");
    await fs.rename(previous.root, moved);
    location = await libraryRegistry.commitMove(
      previous.name,
      previous.locationId,
      moved,
      randomUUID(),
      true
    );
    const files = (await call(`remote-${media}-cache:list`)) as Array<{ localPath: string }>;
    expect(files.map(file => file.localPath)).toEqual([
      path.join(moved, "remote-resources", "old.bin"),
    ]);
    expect(await libraryRemoteMap.cached(resourceContextForLocation(location), url)).toBe(
      path.join(moved, "remote-resources", "old.bin")
    );
    await call(`remote-${media}-cache:delete`, { id: "old" });
    expect(
      await fs.stat(path.join(moved, "remote-resources", "old.bin")).catch(() => null)
    ).toBeNull();
    expect(await libraryRemoteMap.cached(resourceContextForLocation(location), url)).toBeNull();
  });

  it("清理写盘与新下载登记交错时保留新文件的映射", async () => {
    await seed(media);
    const entered = gate(),
      resume = gate();
    const rename = fs.rename.bind(fs);
    let paused = false;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (!paused && String(to).endsWith("remote_local_map.json")) {
        paused = true;
        entered.release();
        await resume.promise;
      }
      return rename(from, to);
    });
    const deletion = call(`remote-${media}-cache:delete`, { id: "old" });
    await entered.promise;
    const newUrl = "https://offline.test/new";
    const newFile = path.join(location.root, "remote-resources", "new.bin");
    const registration = libraryRemoteMap.remember(location.root, newUrl, newFile, () => undefined);
    resume.release();
    await Promise.all([deletion, registration]);
    expect(await libraryRemoteMap.cached(resourceContextForLocation(location), url)).toBeNull();
    expect(await libraryRemoteMap.cached(resourceContextForLocation(location), newUrl)).toBe(
      newFile
    );
    expect(await fs.readFile(newFile, "utf8")).toBe("new cached bytes");
  });
});
