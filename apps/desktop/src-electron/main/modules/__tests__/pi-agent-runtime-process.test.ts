import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ChildProcess } from "node:child_process";
import type { JsonValue } from "@tau/plugins";
import { AgentProtocolPeer } from "@tau/plugins/agent-peer";
import { parseAgentSessionContext } from "@tau/plugins/agent-protocol";
import { RemotePiSession } from "../agent-runtime/session";
import {
  parseAgentRuntimeBootstrap,
  type AgentRuntimeProcess,
  type AgentProcessExit,
} from "../agent-runtime/process";
import { runtimeRecord, runtimeString } from "../agent-runtime/validation";
import { PiSessionAccess } from "../pi-session-access";
import { nodeAgentProcess } from "../agent-runtime/node-process";

// 只模拟传输和 OS 退出边界；握手、双向协议、会话绑定和文件租约都使用真实实现。
class UnconfirmedProcess implements AgentRuntimeProcess {
  readonly pid = 42;
  readonly promptEntered = Promise.withResolvers<void>();
  readonly finishPrompt = Promise.withResolvers<void>();
  private readonly parent = new Set<(value: unknown) => void>();
  private readonly child = new Set<(value: unknown) => void>();
  private readonly exits = new Set<(exit: AgentProcessExit) => void>();
  private worker: AgentProtocolPeer | undefined;
  private ready = false;
  private exited = false;

  async send(value: JsonValue): Promise<void> {
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      value.type === "agent-runtime-bootstrap"
    ) {
      const bootstrap = parseAgentRuntimeBootstrap(value);
      const peer = new AgentProtocolPeer({
        identity: bootstrap.identity,
        session: bootstrap.session,
        transport: {
          postMessage: message => {
            queueMicrotask(() => {
              for (const listener of this.parent) listener(message);
            });
          },
          subscribe: listener => {
            this.child.add(listener);
            return {
              dispose: () => {
                this.child.delete(listener);
              },
            };
          },
        },
      });
      this.worker = peer;
      peer.register(
        { domain: "session", method: "prompt", payloadVersion: { major: 1, minor: 0 } },
        async (value, context) => {
          const input = runtimeRecord(value, "提交输入");
          const inputId = runtimeString(input.inputId, "输入身份");
          for (const payload of [
            { inputId: "unrelated", disposition: "accepted" },
            { inputId, disposition: "not-streaming" },
            { inputId, disposition: "accepted" },
          ]) {
            await context.report({
              domain: "session",
              method: "preflight",
              payloadVersion: { major: 1, minor: 0 },
              payload,
            });
          }
          this.promptEntered.resolve();
          await this.finishPrompt.promise;
          return null;
        }
      );
      let leaseId: string | undefined;
      peer.register(
        {
          domain: "runtime",
          method: "initialize",
          payloadVersion: { major: 1, minor: 0 },
          binding: "runtime",
        },
        async (value, context) => {
          const input = runtimeRecord(value, "会话初始化");
          const bound = runtimeRecord(
            await peer.request(
              {
                domain: "host.context",
                method: "bind",
                payloadVersion: { major: 1, minor: 0 },
                payload: {
                  sessionId: bootstrap.session.sessionId,
                  sessionFile: runtimeString(input.sessionFile, "会话文件"),
                  cwd: bootstrap.cwd,
                  acquire: true,
                },
              },
              { binding: "runtime", parentCallId: context.execution.requestId }
            ),
            "会话绑定"
          );
          peer.replaceSession(parseAgentSessionContext(bound.context));
          leaseId = runtimeString(bound.leaseId, "leaseId");
          return null;
        }
      );
      peer.register(
        {
          domain: "runtime",
          method: "close",
          payloadVersion: { major: 1, minor: 0 },
          binding: "runtime",
        },
        async () => {
          if (leaseId)
            await peer.request(
              {
                domain: "host.context",
                method: "release",
                payloadVersion: { major: 1, minor: 0 },
                payload: { leaseId },
              },
              { binding: "runtime" }
            );
          return null;
        }
      );
      await peer.emit({
        domain: "runtime",
        method: "bootstrapped",
        payloadVersion: { major: 1, minor: 0 },
        payload: null,
      });
    } else
      queueMicrotask(() => {
        for (const listener of this.child) listener(value);
      });
  }

  subscribe(listener: (value: unknown) => void) {
    this.parent.add(listener);
    if (!this.ready) {
      this.ready = true;
      queueMicrotask(() => listener({ type: "agent-runtime-ready" }));
    }
    return {
      dispose: () => {
        this.parent.delete(listener);
      },
    };
  }
  onExit(listener: (exit: AgentProcessExit) => void) {
    this.exits.add(listener);
    return {
      dispose: () => {
        this.exits.delete(listener);
      },
    };
  }
  onError(_listener: (error: Error) => void) {
    return { dispose() {} };
  }
  async terminate(): Promise<void> {
    if (!this.exited) throw new Error("OS did not confirm termination");
  }
  async exit(): Promise<void> {
    this.exited = true;
    for (const listener of [...this.exits]) listener({ code: 0 });
    await this.worker?.dispose();
  }
}

it("原生 preflight 只确认对应 inputId，且不等待整轮 prompt 完成", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-notebook-ack-"));
  const process = new UnconfirmedProcess();
  const accepted: string[] = [];
  let session: RemotePiSession | undefined;
  try {
    session = await RemotePiSession.create({
      id: "notebook-ack",
      workspaceId: "library",
      cwd: root,
      agentDir: join(root, "agent"),
      process: () => process,
      initialization: {
        initialMessages: [],
        sessionFile: join(root, "session.jsonl"),
        piSessionId: "notebook-ack",
      },
      tools: [],
      access: new PiSessionAccess(),
      authorize: async () => undefined,
      systemPrompt: () => "",
      resolveWorkspace: (_target, previous) => previous,
      onPromptAccepted: inputId => accepted.push(inputId),
    });
    let completed = false;
    const sending = session
      .prompt("Notebook question", { inputId: "quote-input", signal: new AbortController().signal })
      .then(() => {
        completed = true;
      });
    await process.promptEntered.promise;
    expect(accepted).toEqual(["quote-input"]);
    expect(completed).toBe(false);
    process.finishPrompt.resolve();
    await sending;
  } finally {
    process.finishPrompt.resolve();
    await process.exit();
    await session?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("终止失败时保留写租约，真实退出到达后才释放并允许接管", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-agent-exit-"));
  const process = new UnconfirmedProcess();
  const access = new PiSessionAccess();
  const file = join(root, "session.jsonl");
  let session: RemotePiSession | undefined;
  try {
    session = await RemotePiSession.create({
      id: "exit-test",
      workspaceId: "workspace",
      cwd: root,
      agentDir: join(root, "agent"),
      process: () => process,
      initialization: { initialMessages: [], sessionFile: file, piSessionId: "test-session" },
      tools: [],
      access,
      authorize: async () => undefined,
      systemPrompt: () => "",
      resolveWorkspace: (_target, previous) => previous,
    });
    await expect(session.dispose()).rejects.toThrow();
    expect(() => access.acquire([file])).toThrow();
    expect(session.hasExited).toBe(false);
    await process.exit();
    await session.dispose();
    expect(session.hasExited).toBe(true);
    const release = access.acquire([file]);
    release();
  } finally {
    await process.exit();
    await session?.dispose().catch(() => {});
    expect(dirname(root)).toBe(resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
  }
});

it("Node 子进程的错误事件不会被当作退出确认", async () => {
  const child = new ChildProcess();
  Object.defineProperty(child, "pid", { value: 42 });
  child.kill = () => {
    queueMicrotask(() => child.emit("error", new Error("termination was not confirmed")));
    return true;
  };
  const process = nodeAgentProcess(child);
  await expect(process.terminate()).rejects.toThrow("termination was not confirmed");
});
