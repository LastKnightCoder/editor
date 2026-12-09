// @vitest-environment node
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { acquireRendererDebugger } from "../renderer-debugger";

function transport() {
  const debuggerApi = new EventEmitter();
  let attached = false;
  const api = Object.assign(debuggerApi, {
    isAttached: () => attached,
    attach: vi.fn(() => {
      attached = true;
    }),
    detach: vi.fn(() => {
      attached = false;
      debuggerApi.emit("detach");
    }),
    sendCommand: vi.fn(async () => ({})),
  });
  const contents = { debugger: api, isDestroyed: () => false, isDevToolsOpened: () => false };
  return { contents, api };
}

it("CPU 结束只释放自己的租约，媒体订阅在最后一个租约释放前继续有效", async () => {
  const { contents, api } = transport();
  const media = acquireRendererDebugger(contents, "media");
  const received: string[] = [];
  media.onMessage(method => received.push(method));
  const cpu = acquireRendererDebugger(contents, "profiler");
  await cpu.send("Profiler.enable");
  cpu.release();
  api.emit("message", {}, "Media.playerCreated", {});
  expect(received).toEqual(["Media.playerCreated"]);
  expect(media.alive()).toBe(true);
  expect(api.detach).not.toHaveBeenCalled();
  media.release();
  expect(api.isAttached()).toBe(false);
});

it("外部连接不可抢占，连接被外部终止后旧租约不可释放新连接", async () => {
  const { contents, api } = transport();
  api.attach();
  expect(() => acquireRendererDebugger(contents, "media")).toThrow("debugger-busy");
  api.detach();
  const media = acquireRendererDebugger(contents, "media");
  api.detach();
  api.attach();
  media.release();
  expect(api.isAttached()).toBe(true);
  await expect(media.send("Media.enable")).rejects.toThrow("target-detached");
});
