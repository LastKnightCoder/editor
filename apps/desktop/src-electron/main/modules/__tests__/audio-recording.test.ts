import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  root: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  updateMeta: vi.fn(),
  updateDuration: vi.fn(),
  db: { transaction: (apply: () => unknown) => apply },
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: never) => ctx.handlers.set(channel, handler) },
  systemPreferences: {},
}));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));
vi.mock("../../services/library-storage/host", () => ({
  libraryExecution: { paths: () => ({ location: { root: ctx.root } }) },
}));
vi.mock("../../services/library-storage/request", () => ({
  libraryRequestHandler: (handler: unknown) => handler,
}));
// 没有 ffmpeg 时保留原始录音，正好覆盖「封装失败也不丢数据」
vi.mock("../../utils/FfmpegService", () => ({
  default: { ensureBinary: vi.fn(async () => Promise.reject(new Error("no ffmpeg"))) },
}));
vi.mock("../database", () => ({ default: { getDatabase: () => ctx.db } }));
vi.mock("../tables/audio-note", () => ({
  default: {
    updateMeta: ctx.updateMeta,
    updateDuration: ctx.updateDuration,
    getById: () => ({ metaInfo: { type: "recording", resourcePath: "" } }),
  },
}));

const call = (channel: string, ...args: unknown[]) => ctx.handlers.get(channel)!({}, ...args);

async function freshModule() {
  vi.resetModules();
  ctx.handlers.clear();
  (await import("../audio-recording")).default.init();
}

beforeEach(async () => {
  ctx.root = await mkdtemp(join(tmpdir(), "tau-recording-"));
  ctx.updateMeta.mockReset().mockImplementation((_db, payload) => payload);
});
afterEach(async () => {
  await rm(ctx.root, { recursive: true, force: true });
});

// 录音中应用崩溃：重启后这段录音要能被找回并写回原来的音频笔记，已录内容一字节不丢
it("录音中途退出后，重启能列出未结束的录音并恢复到原音频笔记", async () => {
  await freshModule();
  const sessionId = (await call("audio-recording:start", {
    audioNoteId: 7,
    database: "library.db",
  })) as string;
  await call("audio-recording:append", sessionId, new Uint8Array([1, 2, 3]));
  await call("audio-recording:append", sessionId, new Uint8Array([4, 5]));

  await freshModule();
  const pending = (await call("audio-recording:pending")) as Array<Record<string, unknown>>;
  expect(pending).toMatchObject([{ sessionId, audioNoteId: 7, database: "library.db", bytes: 5 }]);

  await call("audio-recording:finish", sessionId);
  const meta = ctx.updateMeta.mock.calls[0]?.[1].metaInfo as { type: string; resourcePath: string };
  expect(meta.type).toBe("recording");
  expect(meta.resourcePath).toMatch(/^~\/\.editor\/resources\/.+\.webm$/);
  const saved = join(ctx.root, meta.resourcePath.slice("~/.editor/".length));
  expect([...(await readFile(saved))]).toEqual([1, 2, 3, 4, 5]);
  expect(await readdir(join(ctx.root, "recordings"))).toEqual([]);
  expect(await call("audio-recording:pending")).toEqual([]);
});

it("录音进行中的会话不出现在待恢复列表里", async () => {
  await freshModule();
  const sessionId = await call("audio-recording:start", { audioNoteId: 1, database: "a.db" });
  await call("audio-recording:append", sessionId, new Uint8Array([1]));
  expect(await call("audio-recording:pending")).toEqual([]);
});

// 写库失败不能消耗恢复清单，否则文件虽在磁盘上，用户也再找不回这段录音。
it("收尾写库失败后仍能恢复原始音频并安全重试", async () => {
  await freshModule();
  const id = await call("audio-recording:start", { audioNoteId: 7, database: "library.db" });
  await call("audio-recording:append", id, new Uint8Array([9, 8, 7]));
  ctx.updateMeta.mockImplementationOnce(() => {
    throw new Error("database unavailable");
  });
  await expect(call("audio-recording:finish", id)).rejects.toThrow("database unavailable");
  expect(await call("audio-recording:pending")).toMatchObject([{ sessionId: id, bytes: 3 }]);
  expect([...(await readFile(join(ctx.root, "recordings", `${id}.webm.part`)))]).toEqual([9, 8, 7]);
  expect(await readdir(join(ctx.root, "resources"))).toEqual([]);
  await call("audio-recording:finish", id);
  expect([...(await readFile(join(ctx.root, "resources", `${id}.webm`)))]).toEqual([9, 8, 7]);
  expect(await call("audio-recording:pending")).toEqual([]);
});
