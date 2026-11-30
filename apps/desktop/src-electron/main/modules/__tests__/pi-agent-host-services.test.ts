import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { AgentProtocolPeer, type AgentMessageTransport } from "@tau/plugins/agent-peer";
import { AgentHostServiceRegistry } from "@tau/plugins/agent-host";
import { agentHostServices } from "@tau/plugins/agent-services";
import type { AgentOperation } from "@tau/plugins/agent";
import { bindAgentHostServices } from "../agent-runtime/host-services";
import { AgentModuleScope } from "../agent-runtime/module-scope";
import { agentBlobs, parseAgentBlobReference } from "@tau/plugins/agent-blobs";
import { createAgentBlobHost } from "../../services/agent-blobs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentProtocolMessage } from "@tau/plugins/agent-protocol";
import { EventEmitter } from "node:events";
import { observeAgentClientClosure } from "../../services/agent-client-lifecycle";

it("同一窗口的多个 Agent 只持有一个关闭监听，重载后仍通知且释放后不再回调", () => {
  const client = new EventEmitter();
  const closed = Array.from({ length: 32 }, () => vi.fn());
  const dispose = closed.map(listener => observeAgentClientClosure(client, listener));
  expect(client.listenerCount("destroyed")).toBe(1);
  expect(client.listenerCount("render-process-gone")).toBe(1);
  client.emit("render-process-gone");
  for (const listener of closed) expect(listener).toHaveBeenCalledOnce();
  dispose[0]?.();
  client.emit("destroyed");
  expect(closed[0]).toHaveBeenCalledOnce();
  for (const listener of closed.slice(1)) expect(listener).toHaveBeenCalledTimes(2);
  expect(client.listenerCount("render-process-gone")).toBe(0);
  for (const release of dispose) release();
  expect(client.listenerCount("destroyed")).toBe(0);
});

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const operation = (method: string, major = 1): AgentOperation => ({
  domain: "verification.host",
  method,
  payloadVersion: { major, minor: 0 },
  payload: null,
});

function setup(
  provided?: AgentHostServiceRegistry,
  inspect?: (message: AgentProtocolMessage) => void | Promise<void>
) {
  const channel = new MessageChannel();
  const transport = (port: MessagePort): AgentMessageTransport => ({
    postMessage: message => {
      const pending = inspect?.(message);
      if (pending) return pending.then(() => port.postMessage(message));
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
  });
  const identity = { runtimeId: randomUUID(), generation: randomUUID() };
  const session = { workspaceId: "library-a", sessionId: "conversation", epoch: "open" };
  const client = new AgentProtocolPeer({ identity, session, transport: transport(channel.port1) });
  const host = new AgentProtocolPeer({ identity, session, transport: transport(channel.port2) });
  const registry = provided ?? new AgentHostServiceRegistry();
  const binding = bindAgentHostServices(host, registry);
  const scope = new AgentModuleScope(
    { runtime: identity, session: { ...session, cwd: "verification" } },
    client,
    new AbortController().signal
  );
  const services = scope.services.use(agentHostServices);
  const close = async () => {
    await scope.dispose();
    await binding.dispose();
    if (!provided) registry.dispose();
    await client.dispose();
    await host.dispose();
    channel.port1.close();
    channel.port2.close();
  };
  cleanup.push(close);
  return {
    registry,
    services,
    session,
    scope,
    client,
    host,
    binding,
    close,
    blobs: scope.services.use(agentBlobs),
  };
}

async function blobHost() {
  const root = await mkdtemp(join(tmpdir(), "tau-agent-blob-test-"));
  const directory = join(root, "files");
  const host = createAgentBlobHost(directory);
  cleanup.push(async () => {
    host.services.dispose();
    await host.store.collectUnused();
    if (dirname(resolve(root)) !== resolve(tmpdir()))
      throw new Error("Blob cleanup escaped temporary directory");
    await rm(root, { recursive: true, force: true });
  });
  return { ...host, directory };
}
const blobOperation = (method: string, payload: AgentOperation["payload"]): AgentOperation => ({
  domain: "tau.blobs",
  method,
  payloadVersion: { major: 1, minor: 0 },
  payload,
});

describe("原生运行模块到真实宿主服务路由", () => {
  it("注册冲突不建立资源连接，连接失败会撤回已注册路由并允许重试", async () => {
    const s = setup();
    let connections = 0;
    const registry = new AgentHostServiceRegistry({
      connect: () => {
        connections++;
        throw new Error("connection failed");
      },
    });
    expect(() => bindAgentHostServices(s.host, registry)).toThrow();
    expect(connections).toBe(0);
    await s.binding.dispose();
    expect(() => bindAgentHostServices(s.host, registry)).toThrow("connection failed");
    expect(connections).toBe(1);
    const retried = bindAgentHostServices(s.host, s.registry);
    cleanup.push(async () => {
      await retried.dispose();
    });
    expect(await s.services.forSession(s.session).describe()).toEqual([]);
  });

  it("绑定快照不跟随调用方对象变化，过期会话与错误主版本在执行前失败", async () => {
    const s = setup();
    const effects: string[] = [];
    s.registry.register(operation("write"), (_payload, context) => {
      effects.push(context.execution.workspaceId);
      return context.execution.workspaceId;
    });
    const input = { ...s.session };
    const bound = s.services.forSession(input);
    input.workspaceId = "library-b";
    expect(await bound.request(operation("write"))).toBe(s.session.workspaceId);
    const before = [...effects];
    await expect(
      s.services.forSession({ ...s.session, epoch: "stale" }).request(operation("write"))
    ).rejects.toMatchObject({ code: "SESSION_REPLACED", executionState: "not-started" });
    await expect(bound.request(operation("write", 2))).rejects.toMatchObject({
      code: "INCOMPATIBLE_PAYLOAD",
      executionState: "not-started",
    });
    expect(effects).toEqual(before);
    expect(await bound.describe()).toEqual([
      { domain: "verification.host", method: "write", payloadVersion: { major: 1, minor: 0 } },
    ]);
  });

  it("替换服务方法时已分派调用保持原实现，新调用采用新实现", async () => {
    const s = setup();
    const selected = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const progress: unknown[] = [];
    const old = s.registry.register(operation("replace"), async (_payload, context) => {
      await context.report({ ...operation("selected"), payload: "original" });
      await finish.promise;
      return "original";
    });
    const bound = s.services.forSession(s.session);
    const first = bound.request(operation("replace"), {
      onProgress: event => {
        progress.push(event.payload);
        selected.resolve();
      },
    });
    await selected.promise;
    old.dispose();
    s.registry.register(operation("replace"), async () => "replacement");
    expect(await bound.request(operation("replace"))).toBe("replacement");
    finish.resolve();
    expect(await first).toBe("original");
    expect(progress).toEqual(["original"]);
  });

  it("进度回调触发取消时真实宿主收到信号，取消后的结果不会交付", async () => {
    const s = setup();
    const stopped = Promise.withResolvers<void>();
    s.registry.register(operation("cancel"), async (_payload, context) => {
      await context.report({ ...operation("ready"), payload: null });
      await new Promise((_resolve, reject) => {
        const abort = () => {
          stopped.resolve();
          reject(context.signal.reason);
        };
        if (context.signal.aborted) abort();
        else context.signal.addEventListener("abort", abort, { once: true });
      });
      throw new Error("Aborted service continued");
    });
    const controller = new AbortController();
    const request = s.services.forSession(s.session).request(operation("cancel"), {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    await expect(request).rejects.toMatchObject({ code: "ABORTED", executionState: "unknown" });
    await stopped.promise;
  });
});

describe("真实二进制资源与会话租约", () => {
  it("取消等待中的下载流会取消实际请求，迟到数据不影响同一资源后续读取", async () => {
    const b = await blobHost();
    const response = Promise.withResolvers<void>();
    const deliver = Promise.withResolvers<void>();
    let readId: string | undefined;
    let canceled = false;
    const s = setup(b.services, message => {
      if (message.type === "request") {
        const input = message.payload as { operation?: { domain?: string; method?: string } };
        if (!readId && input.operation?.domain === "tau.blobs" && input.operation.method === "read")
          readId = message.execution.requestId;
      }
      if (readId && message.execution.requestId === readId) {
        if (message.type === "cancel") canceled = true;
        if (message.type === "result") {
          response.resolve();
          return deliver.promise;
        }
      }
    });
    const bytes = new Uint8Array([0, 255, 128, 17]);
    const handle = await s.blobs.forSession(s.session).put(new Blob([bytes]));
    const reader = handle.stream().getReader();
    const pending = reader.read();
    await response.promise;
    try {
      await reader.cancel("consumer stopped");
      expect(await pending).toEqual({ done: true, value: undefined });
      await vi.waitFor(() => expect(canceled).toBe(true));
    } finally {
      deliver.resolve();
      reader.releaseLock();
    }
    expect(new Uint8Array(await (await handle.toBlob()).arrayBuffer())).toEqual(bytes);
    const stopped = handle.stream().getReader();
    await handle.dispose();
    await expect(stopped.read()).rejects.toMatchObject({ code: "RESOURCE_RELEASED" });
    stopped.releaseLock();
    expect(await readdir(b.directory)).toEqual([]);
  });

  it("跨多个分块往返原始文件字节和元数据，释放后清理真实文件", async () => {
    const b = await blobHost();
    const s = setup(b.services);
    const bytes = Uint8Array.from({ length: 3 * 65536 + 17 }, (_value, index) => index % 251);
    const file = new File([bytes], "资料.bin", {
      type: "application/octet-stream",
      lastModified: 1234,
    });
    const handle = await s.blobs.forSession(s.session).put(file);
    const restored = await handle.toBlob();
    expect(restored).toBeInstanceOf(File);
    expect((restored as File).name).toBe(file.name);
    expect((restored as File).lastModified).toBe(file.lastModified);
    expect(new Uint8Array(await restored.arrayBuffer())).toEqual(bytes);
    await handle.dispose();
    expect(await readdir(b.directory)).toEqual([]);
  });

  it("另一个运行时保留资源后原拥有者关闭不会撤销新租约", async () => {
    const b = await blobHost();
    const first = setup(b.services);
    const second = setup(b.services);
    const original = await first.blobs
      .forSession(first.session)
      .put(new Blob(["independent ownership"]));
    const retained = await second.blobs.forSession(second.session).retain(original.reference);
    await first.close();
    expect(await (await retained.toBlob()).text()).toBe("independent ownership");
    await retained.dispose();
    expect(await readdir(b.directory)).toEqual([]);
  });

  it("会话代次替换回收未完成上传，新代次可以独立发布资源", async () => {
    const b = await blobHost();
    const s = setup(b.services);
    await s.services.forSession(s.session).request(blobOperation("begin", { size: 100, type: "" }));
    const next = { ...s.session, epoch: "next" };
    s.host.replaceSession(next);
    s.client.replaceSession(next);
    await b.store.collectUnused();
    expect(await readdir(b.directory)).toEqual([]);
    const handle = await s.blobs.forSession(next).put(new Blob(["new epoch"]));
    expect(await (await handle.toBlob()).text()).toBe("new epoch");
    await handle.dispose();
  });

  it("重复数据块保持幂等，不同内容或跳位不提交，未完整上传不发布", async () => {
    const b = await blobHost();
    const s = setup(b.services);
    const host = s.services.forSession(s.session);
    const opened = (await host.request(blobOperation("begin", { size: 5, type: "" }))) as {
      uploadId: string;
    };
    const first = {
      uploadId: opened.uploadId,
      offset: 0,
      data: Buffer.from([0, 1, 2]).toString("base64"),
    };
    await host.request(blobOperation("append", first));
    await host.request(blobOperation("append", first));
    await expect(
      host.request(
        blobOperation("append", { ...first, data: Buffer.from([9, 8, 7]).toString("base64") })
      )
    ).rejects.toMatchObject({ code: "CHUNK_CONFLICT" });
    await expect(
      host.request(blobOperation("append", { ...first, offset: 4 }))
    ).rejects.toMatchObject({ code: "CHUNK_ORDER_CONFLICT" });
    await expect(
      host.request(blobOperation("seal", { uploadId: opened.uploadId }))
    ).rejects.toMatchObject({ code: "UPLOAD_INCOMPLETE" });
    await host.request(
      blobOperation("append", {
        uploadId: opened.uploadId,
        offset: 3,
        data: Buffer.from([3, 4]).toString("base64"),
      })
    );
    const reference = parseAgentBlobReference(
      await host.request(blobOperation("seal", { uploadId: opened.uploadId }))
    );
    const handle = await s.blobs.forSession(s.session).adopt(reference);
    expect(new Uint8Array(await (await handle.toBlob()).arrayBuffer())).toEqual(
      new Uint8Array([0, 1, 2, 3, 4])
    );
    await handle.dispose();
  });

  it("读取源数据期间取消上传时释放已创建的宿主文件", async () => {
    const b = await blobHost();
    const s = setup(b.services);
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    class GatedBlob extends Blob {
      override slice(start?: number, end?: number, type?: string): Blob {
        const native = super.slice(start, end, type);
        const read = native.arrayBuffer.bind(native);
        native.arrayBuffer = async () => {
          entered.resolve();
          await finish.promise;
          return read();
        };
        return native;
      }
    }
    const controller = new AbortController();
    const uploading = s.blobs
      .forSession(s.session)
      .put(new GatedBlob(["cancel me"]), { signal: controller.signal });
    const rejected = expect(uploading).rejects.toMatchObject({ code: "ABORTED" });
    await entered.promise;
    controller.abort();
    finish.resolve();
    await rejected;
    expect(await readdir(b.directory)).toEqual([]);
  });
});
