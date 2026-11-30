// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerDurableDocuments } from "../durable-document-lifecycle";
import {
  prepareDocumentExit,
  registerDocumentExitIpc,
  requestDocumentWindowClose,
} from "../document-exit";
import type {
  DocumentExitDecision,
  DocumentExitRequest,
} from "../../../../src/shared/document-exit";

const host = vi.hoisted(() => ({
  windows: [] as ReturnType<typeof window>[],
  decide: undefined as
    | ((event: { sender: unknown }, requestId: string, decision: string) => void)
    | undefined,
}));
vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => host.windows },
  ipcMain: {
    handle: (_channel: string, handler: typeof host.decide) => {
      host.decide = handler;
    },
  },
}));
const cleanups: (() => void)[] = [];
function window(id = 1) {
  let destroyed = false;
  const events = new EventEmitter();
  return Object.assign(events, {
    id,
    isDestroyed: () => destroyed,
    isVisible: () => true,
    isFocused: () => true,
    show() {},
    focus() {},
    destroy() {
      destroyed = true;
      events.emit("closed");
    },
    webContents: { isDestroyed: () => destroyed, send: vi.fn() },
  });
}
function decision(win: ReturnType<typeof window>, value: DocumentExitDecision) {
  const call = win.webContents.send.mock.calls.findLast(
    ([channel]) => channel === "documents:exit-blocked"
  );
  if (!call || !host.decide) throw new Error("关闭确认未就绪");
  const request = call[1] as DocumentExitRequest;
  host.decide({ sender: win.webContents }, request.requestId, value);
  return request;
}
beforeEach(() => {
  host.windows = [window()];
  registerDocumentExitIpc();
});
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach(cleanup => cleanup());
  vi.useRealTimers();
});

it("保存失败后取消仍可编辑，下一次关窗重试成功才提交屏障", async () => {
  let failed = true,
    committed = false;
  cleanups.push(
    registerDurableDocuments({
      has: () => true,
      async prepare() {
        if (failed) throw new Error("主库不可写");
        return {
          commit() {
            committed = true;
          },
          rollback() {},
        };
      },
    })
  );
  const win = host.windows[0];
  const closing = prepareDocumentExit({ reason: "window-close", windowId: win.id });
  const cancelled = expect(closing).rejects.toThrow("关闭已取消");
  await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalled());
  decision(win, "cancel");
  await cancelled;
  expect(committed).toBe(false);
  expect(win.isDestroyed()).toBe(false);
  failed = false;
  await expect(prepareDocumentExit({ reason: "window-close", windowId: win.id })).resolves.toBe(
    "saved"
  );
  expect(committed).toBe(true);
});

it("重试使用新屏障，其他窗口和旧确认不能替用户强制退出", async () => {
  let attempts = 0,
    preserved = false;
  cleanups.push(
    registerDurableDocuments({
      has: () => true,
      async prepare() {
        if (++attempts === 1) throw new Error("暂时失败");
        return { commit() {}, rollback() {} };
      },
      preserve() {
        preserved = true;
      },
    })
  );
  const win = host.windows[0];
  const closing = prepareDocumentExit({ reason: "quit" });
  await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalled());
  const request = win.webContents.send.mock.calls[0][1] as DocumentExitRequest;
  expect(() =>
    host.decide?.({ sender: window(2).webContents }, request.requestId, "force")
  ).toThrow("已失效");
  decision(win, "retry");
  await expect(closing).resolves.toBe("saved");
  expect(preserved).toBe(false);
  expect(() => host.decide?.({ sender: win.webContents }, request.requestId, "force")).toThrow(
    "已失效"
  );
});

it("保存超时后可以强制退出，迟到屏障回滚且不能提交", async () => {
  vi.useFakeTimers();
  let finish!: (drain: { commit(): void; rollback(): void }) => void;
  let committed = false,
    rolledBack = false,
    preserved = false;
  cleanups.push(
    registerDurableDocuments({
      has: () => true,
      prepare: () =>
        new Promise(resolve => {
          finish = resolve;
        }),
      preserve() {
        preserved = true;
      },
    })
  );
  const win = host.windows[0];
  const closing = prepareDocumentExit({ reason: "quit" });
  await vi.advanceTimersByTimeAsync(15000);
  decision(win, "force");
  await expect(closing).resolves.toBe("forced");
  expect(preserved).toBe(true);
  finish({
    commit() {
      committed = true;
    },
    rollback() {
      rolledBack = true;
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(rolledBack).toBe(true);
  expect(committed).toBe(false);
});

it("渲染端不应答时再次关窗会保全后关闭，不依赖渲染端确认", async () => {
  let preserved = false;
  cleanups.push(
    registerDurableDocuments({
      has: () => true,
      async prepare() {
        throw new Error("渲染端未应答");
      },
      preserve() {
        preserved = true;
      },
    })
  );
  const win = host.windows[0];
  requestDocumentWindowClose(win);
  await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalled());
  expect(win.isDestroyed()).toBe(false);
  requestDocumentWindowClose(win);
  await vi.waitFor(() => expect(win.isDestroyed()).toBe(true));
  expect(preserved).toBe(true);
});

it("单个恢复介质不可写也不跳过其他正文保全或导致退出崩溃", async () => {
  let preserved = false;
  cleanups.push(
    registerDurableDocuments({
      has: () => true,
      async prepare() {
        throw new Error("SQLITE_FULL");
      },
      preserve() {
        throw new Error("SQLITE_FULL");
      },
    }),
    registerDurableDocuments({
      has: () => true,
      async prepare() {
        return { commit() {}, rollback() {} };
      },
      preserve() {
        preserved = true;
      },
    })
  );
  const win = host.windows[0];
  const closing = prepareDocumentExit({ reason: "quit" });
  await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalled());
  decision(win, "force");
  await expect(closing).resolves.toBe("forced");
  expect(preserved).toBe(true);
});

it("关闭确认窗口不可达时仍保全恢复材料并结束关闭", async () => {
  let preserved = false;
  cleanups.push(
    registerDurableDocuments({
      has: () => true,
      async prepare() {
        throw new Error("主库暂不可写");
      },
      preserve() {
        preserved = true;
      },
    })
  );
  host.windows[0].webContents.send.mockImplementation(() => {
    throw new Error("窗口不可达");
  });
  await expect(prepareDocumentExit({ reason: "quit" })).resolves.toBe("forced");
  expect(preserved).toBe(true);
});
