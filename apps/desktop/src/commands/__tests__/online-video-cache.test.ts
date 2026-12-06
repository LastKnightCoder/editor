import { expect, it, vi } from "vitest";
import {
  ensureOnlineVideo,
  openOnlineVideoPlayback,
  ensureOnlineVideoMedia,
} from "../online-video-cache";
import {
  bindDatabaseCommands,
  invokingCommandScope,
  rememberDatabaseConnection,
} from "@/services/command-context";

const wire = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/electron", () => ({ invoke: wire.invoke, on: vi.fn(), off: vi.fn() }));

it("模块初始化期间切库，缓存和取消仍提交原连接", async () => {
  let ready!: (value: object) => void;
  let downloaded!: (value: object) => void;
  const observed = new Map<string, ReturnType<typeof invokingCommandScope>>();
  wire.invoke.mockImplementation(channel => {
    observed.set(channel, invokingCommandScope());
    if (channel === "module-init:init-module")
      return new Promise(resolve => {
        ready = resolve;
      });
    if (channel === "online-video-cache:ensure")
      return new Promise(resolve => {
        downloaded = resolve;
      });
    return Promise.resolve();
  });
  const origin = { databaseName: "video-origin.db", connectionId: "original" };
  rememberDatabaseConnection(origin);
  const commands = bindDatabaseCommands({ ensureOnlineVideo }, origin);
  const controller = new AbortController();
  const task = commands.ensureOnlineVideo(
    { providerId: "video", ref: { id: "clip" } },
    { signal: controller.signal }
  );
  const result = expect(task).rejects.toMatchObject({ name: "AbortError" });
  rememberDatabaseConnection({ databaseName: "video-other.db", connectionId: "other" });
  ready({ success: true });
  await vi.waitFor(() => expect(observed.get("online-video-cache:ensure")).toEqual(origin));
  controller.abort();
  expect(observed.get("online-video-cache:cancel")).toEqual(origin);
  downloaded({ ok: true, value: { localPath: "/video.mp4", fileSize: 1, cached: false } });
  await result;
});

it.each([
  [
    "playback",
    "online-video-cache:open",
    { mode: "hls", url: "http://127.0.0.1/stream", sessionId: "orphan-session" },
    "online-video-stream:close",
    "orphan-session",
  ],
  [
    "audio",
    "online-video-cache:ensure-media",
    {
      localPath: "/temp/audio.mp3",
      mediaKind: "audio",
      temporary: true,
      temporaryId: "orphan-audio",
    },
    "online-video-stream:release-media",
    "orphan-audio",
  ],
] as const)(
  "取消 %s 后迟到的成功结果会先释放再返回 AbortError",
  async (_kind, channel, value, cleanup, handle) => {
    wire.invoke.mockClear();
    let finish: ((value: object) => void) | undefined;
    wire.invoke.mockImplementation(name =>
      name === channel
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({ success: true })
    );
    const controller = new AbortController();
    const task =
      channel === "online-video-cache:open" ? openOnlineVideoPlayback : ensureOnlineVideoMedia;
    const pending = task({ providerId: "video", ref: { id: "1" } }, { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    controller.abort();
    if (!finish) throw new Error("缺少在途请求");
    finish({ ok: true, value });
    await rejected;
    expect(wire.invoke).toHaveBeenCalledWith(cleanup, handle);
  }
);
