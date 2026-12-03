import { describe, expect, it, vi } from "vitest";
import {
  COMPANION_CAPABILITIES,
  COMPANION_METHODS,
  METHOD_SCOPES,
  RPC_FRAME,
  type ReadyData,
} from "@tau/shared/browser-companion";
import { CompanionConnection, type KeyValueStore } from "../background/connection";
import type { SocketLike } from "../background/rpc-socket";
import {
  hostSupportsCapability,
  hostSupportsMethod,
  isUnsupportedMethodError,
  LEGACY_COMPANION_METHODS,
} from "../shared/compat";

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly sent: string[] = [];

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = 3;
  }

  replyLast(result: unknown) {
    const frame = JSON.parse(this.sent.at(-1) ?? "{}") as { id: string; method: string };
    this.onmessage?.({
      data: JSON.stringify({
        type: RPC_FRAME.response,
        id: frame.id,
        method: frame.method,
        result,
      }),
    });
  }
}

function memoryStore(initial: Record<string, unknown> = {}): KeyValueStore {
  const map = new Map(Object.entries(initial));
  return {
    get: async key => map.get(key) as never,
    set: async (key, value) => {
      map.set(key, value);
    },
    remove: async key => {
      map.delete(key);
    },
  };
}

describe("旧版 Tau 兼容能力协商与降级", () => {
  it("连接未返回 methods/capabilities 的旧版 Tau 时折算为 0.1.0 基础能力集", async () => {
    const socket = new FakeSocket();
    const connection = new CompanionConnection({
      storage: memoryStore({ "companion.token": "t", "companion.clientId": "c" }),
      createSocket: () => {
        queueMicrotask(() => socket.open());
        return socket;
      },
      info: { browser: "Chrome", os: "macOS", version: "0.2.0" },
      onStatus: vi.fn(),
      onNotification: vi.fn(),
      onRequest: vi.fn(async () => undefined),
      onReady: vi.fn(),
    });

    const connecting = connection.start();
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));
    // 模拟 0.1.0 旧版 Tau：ready 中不含 methods / capabilities
    const legacyReady: ReadyData = {
      scopes: ["chat", "annotations", "notes"],
      appVersion: "0.64.1",
      appearance: { theme: "paper", mode: "light" },
    };
    socket.replyLast(legacyReady);
    await connecting;

    const status = connection.current;
    expect(status.state).toBe("ready");
    expect(status.methods).toEqual(LEGACY_COMPANION_METHODS);
    expect(status.capabilities).toEqual([]);

    // 0.1.0 基础方法可用
    expect(hostSupportsMethod(status, COMPANION_METHODS.runStart)).toBe(true);
    expect(hostSupportsMethod(status, COMPANION_METHODS.annotationsSync)).toBe(true);
    expect(hostSupportsMethod(status, COMPANION_METHODS.noteSave)).toBe(true);
    expect(hostSupportsMethod(status, COMPANION_METHODS.libraryPages)).toBe(true);

    // 0.2.0 新增方法与多模态图片提问自动降级为不支持
    expect(hostSupportsMethod(status, COMPANION_METHODS.clipTargets)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.annotationsToCard)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.noteContext)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.libraryNotes)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.pdfInspect)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.videoInspect)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.notebookList)).toBe(false);
    expect(hostSupportsMethod(status, COMPANION_METHODS.notebookBatchImport)).toBe(false);
    expect(hostSupportsCapability(status, "chat.images")).toBe(false);
  });

  it("连接新版 Tau 时按 ready 宣告的方法与能力清单放行", async () => {
    const socket = new FakeSocket();
    const connection = new CompanionConnection({
      storage: memoryStore({ "companion.token": "t", "companion.clientId": "c" }),
      createSocket: () => {
        queueMicrotask(() => socket.open());
        return socket;
      },
      info: { browser: "Chrome", os: "macOS", version: "0.2.0" },
      onStatus: vi.fn(),
      onNotification: vi.fn(),
      onRequest: vi.fn(async () => undefined),
      onReady: vi.fn(),
    });

    const connecting = connection.start();
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));
    socket.replyLast({
      scopes: ["chat", "annotations", "notes", "tools"],
      appVersion: "0.65.0",
      appearance: { theme: "paper", mode: "light" },
      methods: Object.keys(METHOD_SCOPES),
      capabilities: [...COMPANION_CAPABILITIES],
    } satisfies ReadyData);
    await connecting;

    const status = connection.current;
    expect(hostSupportsMethod(status, COMPANION_METHODS.clipTargets)).toBe(true);
    expect(hostSupportsMethod(status, COMPANION_METHODS.notebookBatchImport)).toBe(true);
    expect(hostSupportsMethod(status, COMPANION_METHODS.pdfInspect)).toBe(true);
    expect(hostSupportsCapability(status, "chat.images")).toBe(true);
  });

  it("识别未知方法错误用于运行时兜底降级", () => {
    expect(isUnsupportedMethodError(new Error("未知方法：clip.targets"))).toBe(true);
    expect(isUnsupportedMethodError(new Error("不支持的方法：notebook.batchImport"))).toBe(true);
    expect(isUnsupportedMethodError(new Error("Method not found"))).toBe(true);
    expect(isUnsupportedMethodError(new Error("资料库已切换"))).toBe(false);
  });
});
