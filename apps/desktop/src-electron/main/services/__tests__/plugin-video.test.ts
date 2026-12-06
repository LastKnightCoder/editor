import { VideoHostFailure, videoHostFailureData } from "../../../../shared/video-host-failure";
// @vitest-environment node
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";

const broadcasts = vi.hoisted(() => vi.fn(() => [] as any[]));
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: broadcasts } }));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));

const { PluginVideoRelay } = await import("../plugin-video");

const window = (id: number) =>
  Object.assign(new EventEmitter(), {
    id,
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as WebContents;

const sent = (contents: WebContents, channel: string) =>
  vi.mocked(contents.send).mock.calls.filter(call => call[0] === channel);

it("请求转发到主窗口宿主，只接受同一宿主会话的回复", async () => {
  const relay = new PluginVideoRelay();
  const host = window(1);
  relay.connect(host, "session");
  const pending = relay.request(window(2), "a", { kind: "match", url: "https://v.test/1" });
  const [, message] = sent(host, "plugin-video:request")[0];
  expect(message).toMatchObject({ requestId: "a", hostSession: "session" });
  relay.reply(1, { requestId: "a", hostSession: "stale", response: { ok: true, value: "wrong" } });
  relay.reply(3, {
    requestId: "a",
    hostSession: "session",
    response: { ok: true, value: "wrong" },
  });
  relay.reply(1, {
    requestId: "a",
    hostSession: "session",
    response: { ok: true, value: "test.video" },
  });
  expect(await pending).toBe("test.video");
});

it("插件错误保留名称；无宿主时明确报错", async () => {
  const relay = new PluginVideoRelay();
  await expect(relay.request(null, "x", { kind: "match", url: "u" })).rejects.toThrow(
    "主窗口插件宿主不可用"
  );
  relay.connect(window(1), "session");
  const pending = relay.request(null, "b", { kind: "match", url: "u" });
  relay.reply(1, {
    requestId: "b",
    hostSession: "session",
    response: { ok: false, failure: { domain: "video-host", message: "失败", name: "TypeError" } },
  });
  await expect(pending).rejects.toMatchObject({ message: "失败", name: "TypeError" });
});

it("只有调用方能取消；调用窗口或宿主关闭时回收等待并通知插件侧", async () => {
  const relay = new PluginVideoRelay();
  const host = window(1);
  const caller = window(2);
  relay.connect(host, "session");
  const first = relay.request(caller, "a", { kind: "match", url: "u" });
  relay.cancel(3, "a");
  relay.cancel(2, "a");
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  const second = relay.request(caller, "b", { kind: "match", url: "u" });
  caller.emit("destroyed");
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  const third = relay.request(null, "c", { kind: "match", url: "u" });
  host.emit("render-process-gone");
  await expect(third).rejects.toMatchObject({ name: "AbortError" });
  expect(sent(host, "plugin-video:cancel")).toHaveLength(3);
});

it("主进程调用的取消信号转发给宿主；过期会话的释放不影响新宿主", async () => {
  const relay = new PluginVideoRelay();
  const host = window(1);
  relay.connect(host, "old");
  relay.connect(host, "new");
  relay.release(1, "old");
  expect(relay.providers()).toEqual({ ready: false, providers: [] });
  relay.publish(1, "new", { ready: true, providers: [{ id: "test.video", name: "视频" }] });
  expect(relay.providers()).toEqual({
    ready: true,
    providers: [{ id: "test.video", name: "视频" }],
  });
  const controller = new AbortController();
  const pending = relay.call({ kind: "match", url: "u" }, controller.signal);
  await Promise.resolve();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(sent(host, "plugin-video:cancel")).toHaveLength(1);
});

it("宿主销毁期间广播失败不阻断在途请求清理，也不阻断存活窗口通知", async () => {
  const relay = new PluginVideoRelay();
  const host = window(81),
    caller = window(82);
  let destroyed = false;
  vi.spyOn(host, "isDestroyed").mockImplementation(() => destroyed);
  const live = {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: vi.fn() },
  };
  const racing = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: vi.fn(() => {
        throw new Error("Object has been destroyed");
      }),
    },
  };
  broadcasts.mockReturnValue([{ isDestroyed: () => false, webContents: host }, racing, live]);
  try {
    relay.connect(host, "generation");
    const pending = relay.request(caller, "pending", { kind: "match", url: "u" });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    vi.mocked(host.send).mockClear();
    destroyed = true;
    expect(() => host.emit("destroyed")).not.toThrow();
    expect(host.send).not.toHaveBeenCalled();
    expect(live.webContents.send).toHaveBeenCalledWith("plugin-video:providers", {
      ready: false,
      providers: [],
    });
    await rejected;
  } finally {
    broadcasts.mockReturnValue([]);
  }
});

it("IPC适配返回已有请求的错误而不消耗原pending，成功结果与取消身份仍独立", async () => {
  const relay = new PluginVideoRelay();
  const host = window(1),
    caller = window(2);
  relay.connect(host, "session");
  const pending = relay.requestResponse(caller, "same", { kind: "match", url: "original" });
  const duplicate = await relay.requestResponse(caller, "same", { kind: "match", url: "other" });
  expect(duplicate).toMatchObject({
    ok: false,
    failure: { code: "requestDuplicate", name: "Error" },
  });
  relay.cancel(3, "same");
  relay.reply(1, {
    requestId: "same",
    hostSession: "session",
    response: { ok: true, value: "raw-result" },
  });
  await expect(pending).resolves.toEqual({ ok: true, value: "raw-result" });
});
it("跨桥只给自有错误附码，未知同名同code异常保原name/message且不带私有字段", async () => {
  const relay = new PluginVideoRelay();
  relay.connect(window(1), "session");
  const pending = relay.requestResponse(window(2), "unknown", {
    kind: "resolveUrl",
    pluginId: "source",
    url: "url",
  });
  const raw = Object.assign(new TypeError("provider diagnostic"), {
    code: "providerMissing",
    params: { pluginId: "private" },
    cause: new Error("private cause"),
  });
  const failure = videoHostFailureData(raw);
  relay.reply(1, {
    requestId: "unknown",
    hostSession: "session",
    response: { ok: false, failure },
  });
  const response = await pending;
  expect(response).toMatchObject({
    ok: false,
    failure: { name: "TypeError", message: "provider diagnostic" },
  });
  if (response.ok) throw new Error("expected diagnostic response");
  expect(response.failure.code).toBeUndefined();
  expect(response.failure.params).toBeUndefined();
  expect(response.failure).not.toHaveProperty("cause");
  expect(response.failure).not.toHaveProperty("stack");
  expect(
    videoHostFailureData(new VideoHostFailure("providerMissing", { pluginId: "raw-id" }))
  ).toMatchObject({ code: "providerMissing", params: { pluginId: "raw-id" } });
});

it("等待就绪不会把启动中的空提供方误报为未安装，取消后不影响下一次等待", async () => {
  const relay = new PluginVideoRelay();
  const host = window(91);
  relay.connect(host, "starting");
  const first = new AbortController();
  const cancelled = relay.waitUntilReady(first.signal);
  first.abort();
  await expect(cancelled).rejects.toThrow("尚未就绪");
  const pending = relay.waitUntilReady(new AbortController().signal);
  relay.publish(91, "starting", { ready: false, providers: [] });
  relay.publish(91, "starting", {
    ready: true,
    providers: [{ id: "video.provider", name: "Video" }],
  });
  expect(await pending).toEqual({
    ready: true,
    providers: [{ id: "video.provider", name: "Video" }],
  });
});

it("辅助窗口写入失败传回 picker，原选择会话可继续提交且其他窗口不能冒领应答", async () => {
  const relay = new PluginVideoRelay(),
    host = window(1),
    caller = window(2);
  relay.connect(host, "picker-host");
  const request = relay.request(caller, "picker", {
    kind: "picker",
    pluginId: "cloud",
    multiple: true,
  });
  const selection = { items: [{ title: "A", ref: { id: "a" } }] };
  const failed = relay.select(1, "picker", selection);
  relay.selectionReply(3, "picker", { ok: true, value: undefined });
  relay.selectionReply(2, "picker", {
    ok: false,
    failure: videoHostFailureData(new Error("write failed")),
  });
  expect(await failed).toMatchObject({ ok: false, failure: { message: "write failed" } });
  const retry = relay.select(1, "picker", selection);
  expect(sent(caller, "plugin-video:selection").at(-1)?.[1]).toEqual({
    requestId: "picker",
    selection,
  });
  relay.selectionReply(2, "picker", { ok: true, value: undefined });
  expect(await retry).toEqual({ ok: true, value: undefined });
  relay.reply(1, {
    requestId: "picker",
    hostSession: "picker-host",
    response: { ok: true, value: true },
  });
  expect(await request).toBe(true);
});

it("辅助窗口关闭时同时释放选择等待与原始 picker 请求", async () => {
  const relay = new PluginVideoRelay(),
    host = window(1),
    caller = window(2);
  relay.connect(host, "picker-host");
  const request = relay.requestResponse(caller, "picker", {
    kind: "picker",
    pluginId: "cloud",
    multiple: false,
  });
  const submitting = relay.select(1, "picker", { items: [{ title: "A", ref: { id: "a" } }] });
  caller.emit("destroyed");
  expect(await request).toMatchObject({ ok: false, failure: { code: "hostReleased" } });
  expect(await submitting).toMatchObject({ ok: false });
  expect(await relay.select(1, "picker", {})).toMatchObject({ ok: false });
});
