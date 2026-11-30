import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join, dirname, basename } from "node:path";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { AgentProtocolPeer } from "@tau/plugins/agent-peer";
import { agentJson, parseAgentSessionContext } from "@tau/plugins/agent-protocol";
import type { JsonValue } from "@tau/plugins";
import { AgentRuntimeBindings } from "../agent-runtime/bindings";
import { PiSessionAccess } from "../pi-session-access";

const disposals: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
});

function directory() {
  const parent = resolve(tmpdir());
  const root = mkdtempSync(join(parent, "tau-agent-bindings-"));
  disposals.push(() => {
    if (dirname(root) !== parent || !basename(root).startsWith("tau-agent-bindings-"))
      throw new Error("Unexpected cleanup path");
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function portTransport(port: MessagePort) {
  return {
    postMessage(message: unknown) {
      port.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void) {
      port.on("message", listener);
      return {
        dispose() {
          port.off("message", listener);
        },
      };
    },
  };
}

function connection(
  access: PiSessionAccess,
  resolveWorkspace?: NonNullable<
    ConstructorParameters<typeof AgentRuntimeBindings>[1]
  >["resolveWorkspace"]
) {
  const channel = new MessageChannel();
  const identity = { runtimeId: crypto.randomUUID(), generation: crypto.randomUUID() };
  const session = {
    workspaceId: "library-a",
    sessionId: crypto.randomUUID(),
    epoch: crypto.randomUUID(),
  };
  const host = new AgentProtocolPeer({
    identity,
    session,
    transport: portTransport(channel.port1),
  });
  const worker = new AgentProtocolPeer({
    identity,
    session,
    transport: portTransport(channel.port2),
  });
  const bindings = new AgentRuntimeBindings(host, { access, resolveWorkspace });
  disposals.push(async () => {
    bindings.dispose();
    await host.dispose();
    await worker.dispose();
    channel.port1.close();
    channel.port2.close();
  });
  return { host, worker, bindings };
}

async function bind(
  worker: AgentProtocolPeer,
  target: { cwd: string; sessionFile: string; sessionId: string }
) {
  const response = await worker.request(
    {
      domain: "host.context",
      method: "bind",
      payloadVersion: { major: 1, minor: 0 },
      payload: agentJson({ ...target, acquire: true }),
    },
    { binding: "runtime" }
  );
  if (!response || typeof response !== "object" || Array.isArray(response))
    throw new Error("绑定结果无效");
  worker.replaceSession(parseAgentSessionContext(response.context));
  return response;
}

describe("运行容器的宿主会话绑定", () => {
  it("同一文件只有一个容器持有写租约且释放后可接管", async () => {
    const root = directory();
    const access = new PiSessionAccess();
    const first = connection(access);
    const second = connection(access);
    const target = { cwd: root, sessionFile: join(root, "session.jsonl"), sessionId: "persisted" };
    await bind(first.worker, target);
    await expect(bind(second.worker, target)).rejects.toMatchObject({ code: "SESSION_FILE_BUSY" });
    first.bindings.dispose();
    await expect(bind(second.worker, target)).resolves.toMatchObject({
      context: { sessionId: "persisted" },
    });
  });

  it("重复释放旧租约不会解锁后来获得文件的新写入者", () => {
    const root = directory();
    const access = new PiSessionAccess();
    const file = join(root, "session.jsonl");
    const previous = access.acquire([file]);
    previous();
    const current = access.acquire([file]);
    previous();
    expect(() => access.acquire([file])).toThrow();
    current();
    const next = access.acquire([file]);
    next();
  });

  it("关闭期间的迟到绑定失败不能释放其他容器的新租约", async () => {
    const root = directory();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const access = new PiSessionAccess();
    const first = connection(access, async () => {
      entered.resolve();
      await release.promise;
      return "library-a";
    });
    const second = connection(access);
    const target = { cwd: root, sessionFile: join(root, "session.jsonl"), sessionId: "persisted" };
    const pending = bind(first.worker, target);
    const rejected = expect(pending).rejects.toMatchObject({ code: "SESSION_CLOSED" });
    await entered.promise;
    first.bindings.dispose();
    await bind(second.worker, target);
    release.resolve();
    await rejected;
    expect(() => access.acquire([target.sessionFile])).toThrow();
  });

  it("绑定解析到另一资料库后新调用使用新库而旧回调失效", async () => {
    const root = directory();
    const peers = connection(new PiSessionAccess(), async () => "library-b");
    const previous = peers.worker.forSession();
    const writes: JsonValue[] = [];
    peers.host.register(
      { domain: "data", method: "write", payloadVersion: { major: 1, minor: 0 } },
      (_value, context) => {
        writes.push(context.execution.workspaceId);
        return null;
      }
    );
    await bind(peers.worker, {
      cwd: root,
      sessionFile: join(root, "session.jsonl"),
      sessionId: "next",
    });
    await expect(
      previous.request({
        domain: "data",
        method: "write",
        payloadVersion: { major: 1, minor: 0 },
        payload: null,
      })
    ).rejects.toMatchObject({ code: "SESSION_REPLACED" });
    await peers.worker.request({
      domain: "data",
      method: "write",
      payloadVersion: { major: 1, minor: 0 },
      payload: null,
    });
    expect(writes).toEqual(["library-b"]);
  });

  it("目录别名和真实路径仍共享同一个文件写入边界", () => {
    const root = directory();
    const actual = join(root, "actual");
    const alias = join(root, "alias");
    mkdirSync(actual);
    symlinkSync(actual, alias, process.platform === "win32" ? "junction" : "dir");
    const access = new PiSessionAccess();
    const release = access.acquire([alias]);
    expect(() => access.acquire([join(actual, "session.jsonl")])).toThrow();
    release();
    const file = access.acquire([join(alias, "session.jsonl")]);
    expect(() => access.acquire([join(actual, "session.jsonl")])).toThrow();
    file();
  });
});
