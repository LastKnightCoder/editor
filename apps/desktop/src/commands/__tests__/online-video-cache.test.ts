import { expect, it, vi } from "vitest";
import { ensureOnlineVideo } from "../online-video-cache";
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
