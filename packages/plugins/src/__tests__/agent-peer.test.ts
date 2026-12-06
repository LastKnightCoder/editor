import { MessageChannel, type MessagePort } from "node:worker_threads";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentOperation, AgentProtocolVersion } from "../agent";
import { AgentProtocolPeer, type AgentMessageTransport } from "../agent-peer";
import {
  AGENT_PROTOCOL_VERSION,
  agentJson,
  negotiateAgentProtocol,
  parseAgentProtocolMessage,
  parseAgentSessionContext,
  AgentProtocolError,
  type AgentProtocolMessage,
} from "../agent-protocol";
import type { JsonValue } from "../json";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function barrier() {
  let release: () => void = () => {
    throw new Error("屏障尚未初始化");
  };
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

function transport(port: MessagePort, sent: AgentProtocolMessage[]): AgentMessageTransport {
  return {
    postMessage(message) {
      sent.push(structuredClone(message));
      port.postMessage(message);
    },
    subscribe(listener) {
      port.on("message", listener);
      return {
        dispose: () => {
          port.off("message", listener);
        },
      };
    },
  };
}

function pair(
  options: {
    leftVersion?: AgentProtocolVersion;
    rightVersion?: AgentProtocolVersion;
    onLeftEvent?(message: AgentProtocolMessage): void;
  } = {}
) {
  const { port1, port2 } = new MessageChannel();
  const leftSent: AgentProtocolMessage[] = [];
  const rightSent: AgentProtocolMessage[] = [];
  const errors: AgentProtocolError[] = [];
  const identity = { runtimeId: "container-a", generation: "process-a" };
  const session = { workspaceId: "library-a", sessionId: "conversation-a", epoch: "open-a" };
  const left = new AgentProtocolPeer({
    identity,
    session,
    transport: transport(port1, leftSent),
    version: options.leftVersion,
    onEvent: options.onLeftEvent,
    onError: error => errors.push(error),
  });
  const right = new AgentProtocolPeer({
    identity,
    session,
    transport: transport(port2, rightSent),
    version: options.rightVersion,
    onError: error => errors.push(error),
  });
  cleanup.push(async () => {
    await left.dispose();
    await right.dispose();
    port1.close();
    port2.close();
  });
  return { left, right, leftSent, rightSent, errors, port1, port2 };
}

function operation(method: string, payload: JsonValue = null): AgentOperation {
  return { domain: "test", method, payloadVersion: { major: 1, minor: 0 }, payload };
}

describe("Agent 双向协议", () => {
  it("独立 SDK 或另一运行环境抛出的协议错误保留执行状态和重试语义", async () => {
    const peers = pair();
    const foreign: unknown = runInNewContext(`new class extends Error {
      name = "AgentProtocolError";
      code = "ALREADY_COMMITTED";
      executionState = "committed";
      retryable = false;
      details = { receipt: "saved" };
      constructor() { super("write was committed"); }
    }`);
    expect(foreign).not.toBeInstanceOf(Error);
    peers.right.register(operation("foreign-error"), () => {
      throw foreign;
    });
    await expect(peers.left.request(operation("foreign-error"))).rejects.toMatchObject({
      code: "ALREADY_COMMITTED",
      message: "write was committed",
      executionState: "committed",
      retryable: false,
      details: { receipt: "saved" },
    });
  });

  it("深层工具数据可以往返和去重，循环数据明确失败而不限制普通 JSON 深度", async () => {
    const peers = pair();
    let executions = 0;
    peers.right.register(operation("deep-json"), value => {
      executions++;
      return value;
    });
    let payload: JsonValue = { leaf: "preserved", zero: 0 };
    for (let index = 0; index < 160; index++) payload = { nested: [payload] };
    expect(
      await peers.left.request(operation("deep-json", payload), { requestId: "deep" })
    ).toEqual(payload);
    expect(
      await peers.left.request(operation("deep-json", payload), { requestId: "deep" })
    ).toEqual(payload);
    expect(executions).toBe(1);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => agentJson(cyclic)).toThrowError(expect.objectContaining({ code: "CYCLIC_JSON" }));
    const shared = { value: "shared" };
    const copy = agentJson({ first: shared, second: shared });
    shared.value = "changed";
    expect(copy).toEqual({ first: { value: "shared" }, second: { value: "shared" } });
    class NonJsonValue {
      value = "class instance";
    }
    expect(() => agentJson(new NonJsonValue())).toThrowError(
      expect.objectContaining({ code: "INVALID_JSON" })
    );
  });

  it("并行请求的进度只交给对应调用，重复、错域和结束后的进度不会串入", async () => {
    const peers = pair();
    const started = barrier();
    const release = barrier();
    const observed = barrier();
    const progress: JsonValue[] = [];
    let count = 0;
    peers.left.register(operation("flush"), () => null);
    peers.right.register(operation("stream"), async (payload, context) => {
      await context.report(operation("progress", payload));
      if (++count === 2) started.release();
      await release.promise;
      await context.report(operation("progress", { done: payload }));
      return payload;
    });
    const onProgress = (message: AgentProtocolMessage) => {
      progress.push(message.payload);
      if (progress.length === 2) observed.release();
    };
    const first = peers.left.request(operation("stream", "first"), {
      requestId: "first",
      onProgress,
    });
    const second = peers.left.request(operation("stream", "second"), {
      requestId: "second",
      onProgress,
    });
    await Promise.all([started.promise, observed.promise]);
    const stream = peers.rightSent.find(message => message.type === "stream");
    if (!stream) throw new Error("没有产生进度");
    peers.port2.postMessage(stream);
    peers.port2.postMessage({
      ...stream,
      sequence: 1,
      execution: { ...stream.execution, epoch: "wrong-library-context" },
    });
    await peers.right.request(operation("flush"));
    expect(progress).toEqual(["first", "second"]);
    release.release();
    await expect(Promise.all([first, second])).resolves.toEqual(["first", "second"]);
    peers.port2.postMessage({ ...stream, sequence: 2, payload: "late" });
    await peers.right.request(operation("flush"));
    expect(progress).toEqual(["first", "second", { done: "first" }, { done: "second" }]);
  });

  it("宿主等待工具时仍能处理工具发回的宿主请求", async () => {
    const peers = pair();
    peers.left.register(operation("read-note"), payload => ({ content: payload }));
    peers.right.register(operation("tool"), async (payload, context) => {
      return peers.right.request(operation("read-note", payload), {
        parentCallId: context.execution.requestId,
      });
    });
    await expect(peers.left.request(operation("tool", "note body"))).resolves.toEqual({
      content: "note body",
    });
  });

  it("重复传输已完成请求时重放结果而不重复业务写入", async () => {
    const peers = pair();
    let balance = 0;
    peers.right.register(operation("deposit"), () => ({ balance: ++balance }));
    const request = { requestId: "deposit-once" };
    await expect(
      peers.left.request(operation("deposit", { a: 1, b: 2 }), request)
    ).resolves.toEqual({ balance: 1 });
    await expect(
      peers.left.request(operation("deposit", { b: 2, a: 1 }), request)
    ).resolves.toEqual({ balance: 1 });
    expect(balance).toBe(1);
  });

  it("同一请求身份不能换成另一份业务参数", async () => {
    const peers = pair();
    const writes: JsonValue[] = [];
    peers.right.register(operation("write"), value => {
      writes.push(value);
      return value;
    });
    await peers.left.request(operation("write", "original"), { requestId: "write-id" });
    await expect(
      peers.left.request(operation("write", "replacement"), { requestId: "write-id" })
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    expect(writes).toEqual(["original"]);
  });

  it("声明可重复的不可变读取重新取得内容，业务写入仍保留原有去重语义", async () => {
    const peers = pair();
    let reads = 0;
    peers.right.register({ ...operation("immutable-read"), replay: "repeatable" }, () => {
      reads++;
      return "immutable bytes";
    });
    const options = { requestId: "repeatable-read" };
    expect(await peers.left.request(operation("immutable-read"), options)).toBe("immutable bytes");
    expect(await peers.left.request(operation("immutable-read"), options)).toBe("immutable bytes");
    expect(reads).toBe(2);
  });

  it("重复的在途报文不会启动第二次执行", async () => {
    const peers = pair();
    const entered = barrier();
    const release = barrier();
    let balance = 0;
    peers.right.register(operation("deposit"), async () => {
      entered.release();
      await release.promise;
      return ++balance;
    });
    const result = peers.left.request(operation("deposit"));
    await entered.promise;
    const message = peers.leftSent.find(value => value.type === "request");
    if (!message) throw new Error("请求未发送");
    peers.port1.postMessage(message);
    release.release();
    await expect(result).resolves.toBe(1);
    expect(balance).toBe(1);
  });

  it("取消传播到原执行且迟到返回不能覆盖后续调用", async () => {
    const peers = pair();
    const entered = barrier();
    const release = barrier();
    const aborted = barrier();
    peers.right.register(operation("slow"), async (_payload, context) => {
      context.signal.addEventListener("abort", aborted.release, { once: true });
      entered.release();
      await release.promise;
      return "late";
    });
    peers.right.register(operation("next"), () => "current");
    const controller = new AbortController();
    const result = peers.left.request(operation("slow"), { signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({
      code: "ABORTED",
      executionState: "unknown",
    });
    await entered.promise;
    controller.abort();
    await rejected;
    await aborted.promise;
    release.release();
    await expect(peers.left.request(operation("next"))).resolves.toBe("current");
  });

  // 大请求失败曾只显示取消；诊断信息必须保留，调用者才能决定是否拆分。
  it.each(["分派前", "执行中"])("%s 中断时保留超限原因与大小信息", async phase => {
    const peers = pair();
    const entered = barrier();
    const released = barrier();
    peers.right.register(operation("replace-document"), async (_payload, context) => {
      context.signal.addEventListener("abort", released.release, { once: true });
      entered.release();
      await released.promise;
      context.signal.throwIfAborted();
      return null;
    });
    const failure = new AgentProtocolError(
      "REQUEST_TOO_LARGE",
      "请求过大，请拆分后重试",
      "not-started",
      false,
      { actualBytes: 90_000, maxBytes: 65_536 }
    );
    const controller = new AbortController();
    if (phase === "分派前") controller.abort(failure);
    const result = peers.left.request(operation("replace-document"), { signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({
      code: "REQUEST_TOO_LARGE",
      message: "请求过大，请拆分后重试",
      executionState: "not-started",
      retryable: false,
      details: { actualBytes: 90_000, maxBytes: 65_536 },
    });
    if (phase === "执行中") {
      await entered.promise;
      controller.abort(failure);
    }
    await rejected;
    if (phase === "分派前") expect(peers.leftSent).toEqual([]);
    else await released.promise;
  });

  it.each(["分派前", "执行中"])("%s 的超时中断与用户取消返回不同错误码", async phase => {
    const peers = pair();
    const entered = barrier();
    const released = barrier();
    peers.right.register(operation("read"), async (_payload, context) => {
      context.signal.addEventListener("abort", released.release, { once: true });
      entered.release();
      await released.promise;
      context.signal.throwIfAborted();
      return null;
    });
    const controller = new AbortController();
    const timeout = new DOMException("deadline exceeded", "TimeoutError");
    if (phase === "分派前") controller.abort(timeout);
    const result = peers.left.request(operation("read"), { signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({
      code: "TIMEOUT",
      executionState: phase === "分派前" ? "not-started" : "unknown",
    });
    if (phase === "执行中") {
      await entered.promise;
      controller.abort(timeout);
    }
    await rejected;
    if (phase === "执行中") await released.promise;
  });

  it("接收端换会话引发的中断保留原失效原因", async () => {
    const peers = pair();
    const entered = barrier();
    const released = barrier();
    peers.right.register(operation("read"), async (_payload, context) => {
      context.signal.addEventListener("abort", released.release, { once: true });
      entered.release();
      await released.promise;
      context.signal.throwIfAborted();
      return null;
    });
    const result = peers.left.request(operation("read"));
    const rejected = expect(result).rejects.toMatchObject({
      code: "SESSION_REPLACED",
      executionState: "unknown",
    });
    await entered.promise;
    peers.right.replaceSession({ workspaceId: "library-b", sessionId: "other", epoch: "next" });
    await rejected;
  });

  it("换库或重建前的响应不能认领当前请求", async () => {
    const observed = barrier();
    const peers = pair({ onLeftEvent: () => observed.release() });
    const entered = barrier();
    const release = barrier();
    peers.right.register(operation("read"), async () => {
      entered.release();
      await release.promise;
      return "correct";
    });
    const result = peers.left.request(operation("read"));
    await entered.promise;
    const message = peers.leftSent.find(value => value.type === "request");
    if (!message) throw new Error("请求未发送");
    peers.port2.postMessage({
      ...message,
      type: "result",
      payload: "wrong library",
      execution: { ...message.execution, workspaceId: "library-b" },
    });
    peers.port2.postMessage({
      ...message,
      type: "result",
      payload: "old instance",
      execution: { ...message.execution, generation: "previous" },
    });
    await peers.right.emit(operation("barrier"));
    await observed.promise;
    release.release();
    await expect(result).resolves.toBe("correct");
  });

  it("其他运行或方法的取消不能中止当前调用", async () => {
    const peers = pair();
    const entered = barrier();
    const release = barrier();
    peers.right.register(operation("read"), async (_payload, context) => {
      entered.release();
      await release.promise;
      context.signal.throwIfAborted();
      return "completed";
    });
    peers.right.register(operation("barrier"), () => null);
    const result = peers.left.request(operation("read"), { runId: "current" });
    await entered.promise;
    const message = peers.leftSent.find(value => value.type === "request");
    if (!message) throw new Error("请求未发送");
    peers.port1.postMessage({
      ...message,
      type: "cancel",
      payload: null,
      execution: { ...message.execution, runId: "previous" },
    });
    peers.port1.postMessage({ ...message, type: "cancel", method: "different", payload: null });
    await peers.left.request(operation("barrier"));
    release.release();
    await expect(result).resolves.toBe("completed");
  });

  it("注销并替换方法不会把在途请求改派给新执行器", async () => {
    const peers = pair();
    const entered = barrier();
    const release = barrier();
    const previous = peers.right.register(operation("read"), async () => {
      entered.release();
      await release.promise;
      return "previous";
    });
    const result = peers.left.request(operation("read"));
    await entered.promise;
    await previous.dispose();
    peers.right.register(operation("read"), () => "replacement");
    release.release();
    await expect(result).resolves.toBe("previous");
    await expect(peers.left.request(operation("read"))).resolves.toBe("replacement");
  });

  it("发送后的调用方修改不改变接收端持有的业务参数", async () => {
    const peers = pair();
    peers.right.register(operation("read"), value => value);
    const payload = { note: { content: "original" } };
    const result = peers.left.request(operation("read", payload));
    payload.note.content = "changed";
    await expect(result).resolves.toEqual({ note: { content: "original" } });
  });

  it("协议主版本不匹配时明确失败而不留下永久等待", async () => {
    const peers = pair({
      leftVersion: { major: 1, minor: 0 },
      rightVersion: { major: 2, minor: 0 },
    });
    await expect(peers.left.request(operation("read"))).rejects.toMatchObject({
      code: "INCOMPATIBLE_PROTOCOL",
    });
  });

  it("可关联的畸形返回会结束等待并报告边界错误", async () => {
    const peers = pair();
    const entered = barrier();
    const release = barrier();
    peers.right.register(operation("read"), async () => {
      entered.release();
      await release.promise;
      return null;
    });
    const result = peers.left.request(operation("read"));
    const rejected = expect(result).rejects.toMatchObject({ code: "INVALID_JSON" });
    await entered.promise;
    const message = peers.leftSent.find(value => value.type === "request");
    if (!message) throw new Error("请求未发送");
    peers.port2.postMessage({ ...message, type: "result", payload: undefined });
    await rejected;
    release.release();
  });

  it("同一领域方法可并行保留两个主版本且协商共同次版本", async () => {
    const peers = pair();
    const first = { ...operation("read"), payloadVersion: { major: 1, minor: 2 } };
    const second = { ...operation("read"), payloadVersion: { major: 2, minor: 0 } };
    peers.right.register(first, (_payload, context) => ({
      legacy: true,
      minor: context.payloadVersion.minor,
    }));
    peers.right.register(second, () => ({ content: "new" }));
    await expect(
      peers.left.request({ ...first, payloadVersion: { major: 1, minor: 5 } })
    ).resolves.toEqual({ legacy: true, minor: 2 });
    await expect(peers.left.request(second)).resolves.toEqual({ content: "new" });
    await expect(
      peers.left.request({ ...first, payloadVersion: { major: 3, minor: 0 } })
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_PAYLOAD" });
  });

  it("关闭连接会拒绝在途调用并取消对端正在执行的处理器", async () => {
    const peers = pair();
    const entered = barrier();
    const aborted = barrier();
    peers.right.register(
      operation("read"),
      (_payload, context) =>
        new Promise(resolve => {
          context.signal.addEventListener(
            "abort",
            () => {
              aborted.release();
              resolve(null);
            },
            { once: true }
          );
          entered.release();
        })
    );
    const result = peers.left.request(operation("read"));
    const rejected = expect(result).rejects.toMatchObject({ code: "SESSION_CLOSED" });
    await entered.promise;
    await peers.left.dispose();
    await peers.right.dispose();
    await rejected;
    await aborted.promise;
  });

  it("绑定到旧库的异步回调不会随当前库切换而写入新库", async () => {
    const peers = pair();
    const original = peers.left.forSession();
    const writes: string[] = [];
    peers.right.register(operation("write"), (_value, context) => {
      writes.push(context.execution.workspaceId);
      return context.execution.workspaceId;
    });
    const next = { workspaceId: "library-b", sessionId: "conversation-b", epoch: "new-session" };
    peers.left.replaceSession(next);
    peers.right.replaceSession(next);
    await expect(original.request(operation("write"))).rejects.toMatchObject({
      code: "SESSION_REPLACED",
    });
    await expect(peers.left.request(operation("write"))).resolves.toBe("library-b");
    expect(writes).toEqual(["library-b"]);
  });

  it("会话替换会取消旧的在途业务操作而不取消全局操作", async () => {
    const peers = pair();
    const entered = barrier();
    const release = barrier();
    const authEntered = barrier();
    const authRelease = barrier();
    const writes: string[] = [];
    peers.right.register(operation("write"), async (_value, context) => {
      entered.release();
      await release.promise;
      context.signal.throwIfAborted();
      writes.push(context.execution.workspaceId);
      return null;
    });
    peers.right.register({ ...operation("auth"), binding: "runtime" }, async () => {
      authEntered.release();
      await authRelease.promise;
      return "saved";
    });
    const pending = peers.left.request(operation("write"));
    const rejected = expect(pending).rejects.toMatchObject({ code: "SESSION_REPLACED" });
    const auth = peers.left.request(operation("auth"), { binding: "runtime" });
    await Promise.all([entered.promise, authEntered.promise]);
    const next = { workspaceId: "library-b", sessionId: "conversation-b", epoch: "next" };
    peers.left.replaceSession(next);
    peers.right.replaceSession(next);
    await rejected;
    release.release();
    authRelease.release();
    await expect(auth).resolves.toBe("saved");
    expect(writes).toEqual([]);
  });

  it("原生切换会话时控制调用可用旧上下文完成并建立新上下文", async () => {
    const peers = pair();
    peers.left.register(
      { ...operation("apply-session"), binding: "runtime" },
      (payload, context) => {
        peers.left.replaceSession(parseAgentSessionContext(payload), {
          retainRequestIds: context.execution.parentCallId ? [context.execution.parentCallId] : [],
        });
        return null;
      }
    );
    peers.right.register(operation("switch"), async (_value, context) => {
      const next = { workspaceId: "library-b", sessionId: "conversation-b", epoch: "next" };
      peers.right.replaceSession(next, { retainRequestIds: [context.execution.requestId] });
      await peers.right.forSession(context.execution).request(operation("apply-session", next), {
        binding: "runtime",
        parentCallId: context.execution.requestId,
      });
      return next.sessionId;
    });
    await expect(peers.left.request(operation("switch"))).resolves.toBe("conversation-b");
    expect(peers.left.sessionContext).toEqual(peers.right.sessionContext);
    expect(peers.left.sessionContext.workspaceId).toBe("library-b");
  });

  it("调用方的运行级标记不能绕过接收端业务方法的上下文校验", async () => {
    const peers = pair();
    const original = peers.left.forSession();
    const writes: JsonValue[] = [];
    peers.right.register(operation("write"), value => {
      writes.push(value);
      return null;
    });
    const next = { workspaceId: "library-b", sessionId: "conversation-b", epoch: "next" };
    peers.left.replaceSession(next);
    peers.right.replaceSession(next);
    await expect(
      original.request(operation("write", "stale"), { binding: "runtime" })
    ).rejects.toMatchObject({ code: "SESSION_REPLACED" });
    expect(writes).toEqual([]);
  });

  it("已提交的旧会话事件仍保留原始归属而不改写为当前会话", async () => {
    const observed = barrier();
    const received: AgentProtocolMessage[] = [];
    const peers = pair({
      onLeftEvent(message) {
        received.push(message);
        observed.release();
      },
    });
    const original = peers.right.forSession();
    const next = { workspaceId: "library-b", sessionId: "conversation-b", epoch: "next" };
    peers.left.replaceSession(next);
    peers.right.replaceSession(next);
    await original.emit(operation("committed", { entryId: "previous-entry" }));
    await observed.promise;
    expect(
      received.map(message => ({
        workspaceId: message.execution.workspaceId,
        sessionId: message.execution.sessionId,
        payload: message.payload,
      }))
    ).toEqual([
      {
        workspaceId: "library-a",
        sessionId: "conversation-a",
        payload: { entryId: "previous-entry" },
      },
    ]);
    expect(peers.left.sessionContext).toEqual(next);
  });

  it("新领域与未知载荷字段可以通过同主版本边界往返", () => {
    const message: AgentProtocolMessage = {
      version: AGENT_PROTOCOL_VERSION,
      execution: {
        runtimeId: "runtime",
        workspaceId: "library",
        sessionId: "chat",
        epoch: "session-open",
        generation: "open",
        requestId: "input",
      },
      type: "event",
      domain: "plugin.future-domain",
      method: "future-event",
      payloadVersion: { major: 1, minor: 9 },
      payload: { future: { opaque: [null, false, 0, "value"] } },
    };
    expect(parseAgentProtocolMessage(structuredClone(message))).toEqual(message);
    expect(negotiateAgentProtocol({ major: 3, minor: 5 }, { major: 3, minor: 2 })).toEqual({
      major: 3,
      minor: 2,
    });
  });
});
