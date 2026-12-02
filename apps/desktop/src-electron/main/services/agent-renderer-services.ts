import { ipcMain, type WebContents } from "electron";
import { AgentProtocolPeer, type AgentMethodContext } from "@tau/plugins/agent-peer";
import type { AgentOperation } from "@tau/plugins/agent";
import {
  AgentProtocolError,
  parseAgentExecutionStamp,
  parseAgentOperation,
  parseAgentProtocolMessage,
} from "@tau/plugins/agent-protocol";
import {
  agentRendererServiceCallKey as callKey,
  type AgentRendererServiceRegistration,
} from "../../../shared/agent-services";
import type { JsonValue } from "@tau/plugins";
import { runtimeRecord, runtimeString } from "../modules/agent-runtime/validation";
import { observeAgentClientClosure } from "./agent-client-lifecycle";

const databaseKey = (name: string) => name.replace(/\.db$/, "");
type Registration = AgentRendererServiceRegistration & {
  controller: AbortController;
  listeners: Map<string, (value: unknown) => void>;
};
const registrationKey = (input: AgentRendererServiceRegistration) =>
  input.kind === "application" ? "application" : `workspace:${databaseKey(input.databaseName)}`;

/** 主进程只路由到原窗口和登记代次；同步回调始终留在浏览器插件的原运行环境。 */
export class AgentRendererServices {
  private readonly owners = new Map<WebContents, Map<string, Registration>>();
  private readonly watched = new WeakSet<WebContents>();

  get pendingCallCount(): number {
    let count = 0;
    for (const entries of this.owners.values())
      for (const registration of entries.values()) count += registration.listeners.size;
    return count;
  }

  register(owner: WebContents, input: AgentRendererServiceRegistration): void {
    if (owner.isDestroyed())
      throw new AgentProtocolError("CLIENT_UNAVAILABLE", "插件服务窗口已关闭");
    let entries = this.owners.get(owner);
    if (!entries) this.owners.set(owner, (entries = new Map()));
    const key = registrationKey(input);
    if (
      [...entries.entries()].some(
        ([name, entry]) => name !== key && entry.registrationId === input.registrationId
      )
    )
      throw new AgentProtocolError("SERVICE_REFERENCE_CONFLICT", "服务宿主代次不能代表不同拥有者");
    const previous = entries.get(key);
    if (previous?.registrationId === input.registrationId) {
      if (
        previous.kind === "workspace" &&
        input.kind === "workspace" &&
        previous.workspaceId !== input.workspaceId
      )
        throw new AgentProtocolError(
          "SERVICE_REFERENCE_CONFLICT",
          "同一插件服务宿主不能替换工作区身份"
        );
      return;
    }
    previous?.controller.abort(
      new AgentProtocolError("SERVICE_REPLACED", "原插件服务宿主已替换", "unknown")
    );
    entries.set(key, { ...input, controller: new AbortController(), listeners: new Map() });
    if (!this.watched.has(owner)) {
      this.watched.add(owner);
      const release = () => this.release(owner);
      observeAgentClientClosure(owner, release);
      owner.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (!isInPlace && isMainFrame) release();
      });
    }
  }

  release(owner: WebContents, registrationId?: string): void {
    const entries = this.owners.get(owner);
    if (!entries) return;
    for (const [key, registration] of entries) {
      if (registrationId !== undefined && registration.registrationId !== registrationId) continue;
      entries.delete(key);
      registration.controller.abort(
        new AgentProtocolError("SERVICE_RELEASED", "原插件服务宿主已退出", "unknown")
      );
    }
    if (!entries.size) this.owners.delete(owner);
  }

  receive(owner: WebContents, registrationId: string, input: unknown): void {
    const message = parseAgentProtocolMessage(input);
    const registration = [...(this.owners.get(owner)?.values() ?? [])].find(
      entry => entry.registrationId === registrationId
    );
    if (registration?.registrationId !== registrationId) return;
    registration.listeners.get(callKey(message.execution))?.(message);
  }

  async call(
    owner: WebContents | undefined,
    operation: AgentOperation,
    context: AgentMethodContext,
    source?: { databaseName: string } | { workspaceId: string } | { kind: "application" }
  ): Promise<JsonValue> {
    if (!owner || owner.isDestroyed())
      throw new AgentProtocolError("SERVICE_UNAVAILABLE", "本次会话没有可用的浏览器插件服务");
    const entries = this.owners.get(owner);
    const registration =
      source && "kind" in source
        ? entries?.get("application")
        : source && "workspaceId" in source
          ? [...(entries?.values() ?? [])].find(
              entry => entry.kind === "workspace" && entry.workspaceId === source.workspaceId
            )
          : entries?.get(
              `workspace:${databaseKey(source?.databaseName ?? context.execution.workspaceId)}`
            );
    if (!registration)
      throw new AgentProtocolError("SERVICE_UNAVAILABLE", "原浏览器服务宿主尚未就绪");
    const key = callKey(context.execution);
    if (registration.listeners.has(key))
      throw new AgentProtocolError("REQUEST_CONFLICT", "插件服务请求已在执行");
    const signal = AbortSignal.any([context.signal, registration.controller.signal]);
    signal.throwIfAborted();
    const peer = new AgentProtocolPeer({
      identity: context.execution,
      session: context.execution,
      transport: {
        postMessage(message) {
          if (owner.isDestroyed())
            throw new AgentProtocolError("CLIENT_UNAVAILABLE", "插件服务窗口已关闭", "unknown");
          owner.send("plugin-agent:service-frame", {
            registrationId: registration.registrationId,
            message,
          });
        },
        subscribe(listener) {
          registration.listeners.set(key, listener);
          return {
            dispose() {
              registration.listeners.delete(key);
            },
          };
        },
      },
    });
    let reported: Promise<void> = Promise.resolve();
    try {
      const result = await peer.request(operation, {
        ...context.execution,
        signal,
        onProgress: message => {
          const progress = parseAgentOperation(message);
          reported = reported.then(() => context.report(progress));
          void reported.catch(() => {});
        },
      });
      await reported;
      return result;
    } finally {
      await peer.dispose();
      if (!owner.isDestroyed()) {
        try {
          owner.send("plugin-agent:service-close", {
            registrationId: registration.registrationId,
            execution: context.execution,
          });
        } catch (error) {
          console.warn("插件服务调用回收通知失败", error);
        }
      }
    }
  }
}

export const agentRendererServices = new AgentRendererServices();

export function installAgentRendererServicesIpc(): void {
  ipcMain.handle("plugin-agent:services-ready", (event, value: unknown) => {
    const input = runtimeRecord(value, "插件服务登记");
    if (input.kind !== "application" && input.kind !== "workspace")
      throw new AgentProtocolError("INVALID_ARGUMENT", "浏览器服务拥有者类型无效");
    agentRendererServices.register(event.sender, {
      registrationId: runtimeString(input.registrationId, "插件服务宿主代次"),
      ...(input.kind === "application"
        ? { kind: "application" }
        : {
            kind: "workspace",
            databaseName: runtimeString(input.databaseName, "插件服务资料库"),
            workspaceId: runtimeString(input.workspaceId, "插件服务工作区"),
          }),
    });
  });
  ipcMain.handle("plugin-agent:services-release", (event, registrationId: unknown) => {
    agentRendererServices.release(event.sender, runtimeString(registrationId, "插件服务宿主代次"));
  });
  ipcMain.handle("plugin-agent:service-frame", (event, value: unknown) => {
    const input = runtimeRecord(value, "插件服务消息");
    const message = parseAgentProtocolMessage(input.message);
    parseAgentExecutionStamp(message.execution);
    agentRendererServices.receive(
      event.sender,
      runtimeString(input.registrationId, "插件服务宿主代次"),
      message
    );
  });
}
