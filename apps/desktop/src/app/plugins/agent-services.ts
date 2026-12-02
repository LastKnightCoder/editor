import type { Descendant } from "slate";
import type { PluginServices } from "@tau/plugins";
import { AgentPluginServiceDirectory } from "@tau/plugins/agent-plugin-service-host";
import { AgentProtocolPeer } from "@tau/plugins/agent-peer";
import {
  agentJson,
  AgentProtocolError,
  parseAgentExecutionStamp,
  parseAgentProtocolMessage,
} from "@tau/plugins/agent-protocol";
import { parseAgentPluginServiceRef } from "@tau/plugins/agent-plugin-services";
import { on, off, isElectron } from "@/electron";
import { withModule } from "@/commands/module-init";
import {
  agentRendererServiceCallKey as callKey,
  type AgentRendererServiceFrame,
  type AgentRendererServiceClose,
  type AgentRendererServiceOwner,
} from "../../../shared/agent-services";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_ARGUMENT", "插件服务输入必须是对象");
  return value as Record<string, unknown>;
}
function nodes(value: unknown): Descendant[] {
  if (!Array.isArray(value)) throw new AgentProtocolError("INVALID_ARGUMENT", "正文必须是节点数组");
  const pending: unknown[] = [...value];
  while (pending.length) {
    const node = record(pending.pop());
    if (typeof node.text === "string" && node.children === undefined) continue;
    if (typeof node.type !== "string" || !Array.isArray(node.children))
      throw new AgentProtocolError("INVALID_ARGUMENT", "正文节点缺少文本或元素类型与子节点");
    for (const child of node.children) pending.push(child);
  }
  return value as Descendant[];
}

function connectRendererServices(
  owner: AgentRendererServiceOwner,
  register: (peer: AgentProtocolPeer) => void,
  onDispose?: () => void
) {
  const registrationId = crypto.randomUUID();
  const peers = new Map<string, { peer: AgentProtocolPeer; receive(value: unknown): void }>();
  let disposed = false;
  let sent = false;
  let closing: Promise<void> | undefined;
  const receive = (_event: unknown, frame: AgentRendererServiceFrame) => {
    if (disposed || frame?.registrationId !== registrationId) return;
    const message = parseAgentProtocolMessage(frame.message);
    const key = callKey(message.execution);
    let call = peers.get(key);
    if (!call) {
      if (message.type !== "request") return;
      let dispatch: (value: unknown) => void = () => {};
      const peer = new AgentProtocolPeer({
        identity: message.execution,
        session: message.execution,
        transport: {
          postMessage: value =>
            window.electron.invoke("plugin-agent:service-frame", {
              registrationId,
              message: value,
            }),
          subscribe(listener) {
            dispatch = listener;
            return {
              dispose() {
                dispatch = () => {};
              },
            };
          },
        },
      });
      register(peer);
      call = { peer, receive: value => dispatch(value) };
      peers.set(key, call);
    }
    call.receive(message);
  };
  const close = (_event: unknown, message: AgentRendererServiceClose) => {
    if (message?.registrationId !== registrationId) return;
    const key = callKey(parseAgentExecutionStamp(message.execution));
    const call = peers.get(key);
    if (!call) return;
    peers.delete(key);
    void call.peer.dispose().catch(error => console.warn("插件服务调用清理失败", error));
  };
  if (isElectron) {
    on("plugin-agent:service-frame", receive);
    on("plugin-agent:service-close", close);
  }
  const ready = isElectron
    ? withModule("plugin-local", async () => {
        if (disposed) throw new DOMException("插件服务宿主已退出", "AbortError");
        sent = true;
        await window.electron.invoke("plugin-agent:services-ready", {
          registrationId,
          ...owner,
        });
        if (disposed) throw new DOMException("插件服务宿主已退出", "AbortError");
      })
    : Promise.resolve();
  void ready.catch(error => {
    if (!disposed) console.warn("Agent 插件服务宿主连接失败", error);
  });
  return {
    ready,
    get pendingCallCount(): number {
      return peers.size;
    },
    dispose(): Promise<void> {
      if (closing) return closing;
      disposed = true;
      if (isElectron) {
        off("plugin-agent:service-frame", receive);
        off("plugin-agent:service-close", close);
      }
      onDispose?.();
      const calls = [...peers.values()];
      peers.clear();
      closing = (async () => {
        const results = await Promise.allSettled([
          ...calls.map(call => call.peer.dispose()),
          ...(sent
            ? [window.electron.invoke("plugin-agent:services-release", registrationId)]
            : []),
        ]);
        const errors = results
          .filter(result => result.status === "rejected")
          .map(result => result.reason);
        if (errors.length) throw new AggregateError(errors, "Agent 插件服务宿主清理失败");
      })();
      return closing;
    },
  };
}

export function connectAgentSessionRenderer() {
  return connectRendererServices({ kind: "application" }, peer => {
    peer.register(
      { domain: "tau.session", method: "assemble", payloadVersion: { major: 1, minor: 0 } },
      async (value, context) => {
        const { preparePiToolSession } = await import("@/services/piToolBridge");
        return agentJson(await preparePiToolSession(value, context));
      }
    );
  });
}

export function connectAgentServiceRenderer(options: {
  databaseName: string;
  workspaceId: string;
  services?: PluginServices;
}) {
  const directory = new AgentPluginServiceDirectory(options);
  const connection = connectRendererServices(
    { kind: "workspace", databaseName: options.databaseName, workspaceId: options.workspaceId },
    peer => {
      peer.register(
        { domain: "tau.plugins.services", method: "call", payloadVersion: { major: 1, minor: 0 } },
        (value, context) => {
          const input = record(value);
          return directory.invoke(
            parseAgentPluginServiceRef(input.reference),
            agentJson(input.payload),
            context
          );
        }
      );
      for (const method of ["deserialize", "serialize", "render"] as const) {
        peer.register(
          { domain: "tau.markdown", method, payloadVersion: { major: 1, minor: 0 } },
          async (value, context) => {
            if (
              context.execution.workspaceId.replace(/\.db$/, "") !==
              options.databaseName.replace(/\.db$/, "")
            )
              throw new AgentProtocolError("SERVICE_WORKSPACE_CONFLICT", "转换服务不属于原资料库");
            const implementation = options.services?.markdown;
            if (!implementation)
              throw new AgentProtocolError("SERVICE_UNAVAILABLE", "当前窗口没有 Markdown 转换服务");
            const input = record(value);
            if (input.codecs !== undefined)
              throw new AgentProtocolError(
                "CODEC_EXECUTION_LOCATION",
                "自定义同步 codec 应在原插件中 expose 转换回调"
              );
            let result: unknown;
            if (method === "serialize")
              result = await implementation.serialize(nodes(input.nodes), {
                signal: context.signal,
              });
            else {
              if (typeof input.source !== "string")
                throw new AgentProtocolError("INVALID_ARGUMENT", "Markdown 源必须是字符串");
              if (method === "deserialize")
                result = await implementation.deserialize(input.source, { signal: context.signal });
              else {
                if (input.theme !== undefined && input.theme !== "light" && input.theme !== "dark")
                  throw new AgentProtocolError("INVALID_ARGUMENT", "Markdown 展示主题无效");
                result = await implementation.render(input.source, {
                  theme: input.theme,
                  signal: context.signal,
                });
              }
            }
            context.signal.throwIfAborted();
            return agentJson(JSON.parse(JSON.stringify(result)));
          }
        );
      }
    },
    () => directory.dispose()
  );
  return Object.assign(connection, { directory });
}
