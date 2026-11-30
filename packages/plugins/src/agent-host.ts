import type { Disposable, JsonValue } from "./contract";
import type {
  AgentMethodContext,
  AgentMethodHandler,
  AgentProtocolPeer,
  AgentReplayPolicy,
} from "./agent-peer";
import type { AgentHostMethod } from "./agent-services";
import type { AgentOperation } from "./agent";
import {
  agentJson,
  AgentProtocolError,
  negotiateAgentProtocol,
  parseAgentOperation,
} from "./agent-protocol";

interface Method {
  readonly description: AgentHostMethod;
  readonly execute: AgentMethodHandler;
  readonly replay: AgentReplayPolicy;
}
const key = (value: AgentHostMethod) =>
  JSON.stringify([value.domain, value.method, value.payloadVersion.major]);

/** 注销只撤销后续发现，已分派调用继续持有原实现；取消由调用的实际 signal 传递。 */
export class AgentHostServiceRegistry implements Disposable {
  private readonly methods = new Map<string, Method>();
  private closed = false;

  constructor(private readonly options: { connect?(peer: AgentProtocolPeer): Disposable } = {}) {}

  connect(peer: AgentProtocolPeer): Disposable {
    this.assertOpen();
    return this.options.connect?.(peer) ?? { dispose() {} };
  }

  register(
    description: AgentHostMethod,
    execute: AgentMethodHandler,
    options: { replay?: AgentReplayPolicy } = {}
  ): Disposable {
    this.assertOpen();
    const operation = parseAgentOperation({ ...description, payload: null });
    if (typeof execute !== "function")
      throw new AgentProtocolError("INVALID_SERVICE", "宿主方法缺少实现");
    const route = key(operation);
    if (this.methods.has(route))
      throw new AgentProtocolError("METHOD_CONFLICT", "宿主方法版本已注册");
    const method: Method = {
      description: {
        domain: operation.domain,
        method: operation.method,
        payloadVersion: operation.payloadVersion,
      },
      execute,
      replay: options.replay ?? "retain",
    };
    this.methods.set(route, method);
    return {
      dispose: () => {
        if (this.methods.get(route) === method) this.methods.delete(route);
      },
    };
  }

  describe(): readonly AgentHostMethod[] {
    this.assertOpen();
    return [...this.methods.values()].map(({ description }) => ({
      ...description,
      payloadVersion: { ...description.payloadVersion },
    }));
  }

  replayPolicy(operation: AgentOperation): AgentReplayPolicy {
    return this.methods.get(key(operation))?.replay ?? "retain";
  }

  async invoke(input: AgentOperation, context: AgentMethodContext): Promise<JsonValue> {
    this.assertOpen();
    const operation = parseAgentOperation(input);
    const method = this.methods.get(key(operation));
    if (!method) {
      const known = [...this.methods.values()].some(
        ({ description }) =>
          description.domain === operation.domain && description.method === operation.method
      );
      throw new AgentProtocolError(
        known ? "INCOMPATIBLE_PAYLOAD" : "UNKNOWN_METHOD",
        known ? "宿主方法数据版本不兼容" : "宿主方法尚未实现"
      );
    }
    const payloadVersion = negotiateAgentProtocol(
      method.description.payloadVersion,
      operation.payloadVersion
    );
    context.signal.throwIfAborted();
    const result = await method.execute(operation.payload, {
      ...context,
      payloadVersion,
      report: progress => context.report(parseAgentOperation(progress)),
    });
    context.signal.throwIfAborted();
    return agentJson(result);
  }

  dispose(): void {
    this.closed = true;
    this.methods.clear();
  }
  private assertOpen(): void {
    if (this.closed) throw new AgentProtocolError("SERVICE_UNAVAILABLE", "宿主服务已关闭");
  }
}
