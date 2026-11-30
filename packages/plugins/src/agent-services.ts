import type { AgentLocalContract, AgentSessionContext, AgentOperation } from "./agent";
import type { AgentBoundPeer, AgentRequestOptions } from "./agent-peer";
import type { JsonValue } from "./json";
import {
  agentJson,
  AgentProtocolError,
  parseAgentOperation,
  parseAgentSessionContext,
} from "./agent-protocol";

export interface AgentRpcService extends AgentBoundPeer {
  readonly context: AgentSessionContext;
}

export const agentRpc: AgentLocalContract<AgentRpcService> = Object.freeze({
  id: "tau.services.rpc",
  major: 1,
  minMinor: 0,
  is(value: unknown): value is AgentRpcService {
    return (
      !!value &&
      typeof value === "object" &&
      "context" in value &&
      !!value.context &&
      typeof value.context === "object" &&
      "request" in value &&
      typeof value.request === "function" &&
      "emit" in value &&
      typeof value.emit === "function"
    );
  },
});

export type AgentHostMethod = Pick<AgentOperation, "domain" | "method" | "payloadVersion">;
export interface AgentHostCallOptions extends Omit<
  AgentRequestOptions,
  "session" | "binding" | "onProgress"
> {
  onProgress?(operation: AgentOperation): void;
}
export interface AgentBoundHostServices {
  readonly context: AgentSessionContext;
  describe(options?: AgentHostCallOptions): Promise<readonly AgentHostMethod[]>;
  request(operation: AgentOperation, options?: AgentHostCallOptions): Promise<JsonValue>;
}
export interface AgentHostServices {
  forSession(context: AgentSessionContext): AgentBoundHostServices;
}
export const agentHostServices: AgentLocalContract<AgentHostServices> = Object.freeze({
  id: "tau.services.host",
  major: 1,
  minMinor: 0,
  is(value: unknown): value is AgentHostServices {
    return (
      !!value &&
      typeof value === "object" &&
      "forSession" in value &&
      typeof value.forSession === "function"
    );
  },
});

/** 业务调用显式绑定会话快照，异步工作不会跟随后来选中的资料库。 */
export function createAgentHostServices(rpc: AgentRpcService): AgentHostServices {
  return Object.freeze({
    forSession(value: AgentSessionContext): AgentBoundHostServices {
      const context = Object.freeze(parseAgentSessionContext(value));
      const call = (method: string, payload: JsonValue, options?: AgentHostCallOptions) =>
        rpc.request(
          { domain: "host.services", method, payloadVersion: { major: 1, minor: 0 }, payload },
          {
            ...options,
            onProgress: message => options?.onProgress?.(parseAgentOperation(message.payload)),
          }
        );
      return Object.freeze({
        context,
        async describe(options?: AgentHostCallOptions) {
          const methods = await call("describe", agentJson({ context }), options);
          if (!Array.isArray(methods))
            throw new AgentProtocolError(
              "INVALID_SERVICE_DESCRIPTION",
              "宿主服务描述无效",
              "unknown"
            );
          return methods.map(method => {
            const parsed = parseAgentOperation({ ...(method as object), payload: null });
            return {
              domain: parsed.domain,
              method: parsed.method,
              payloadVersion: parsed.payloadVersion,
            };
          });
        },
        request(operation: AgentOperation, options?: AgentHostCallOptions) {
          return call(
            "request",
            agentJson({ context, operation: parseAgentOperation(operation) }),
            options
          );
        },
      });
    },
  });
}
