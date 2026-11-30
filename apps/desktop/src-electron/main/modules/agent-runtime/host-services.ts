import type { AgentHostServiceRegistry } from "@tau/plugins/agent-host";
import type { AgentProtocolPeer, AgentMethodContext } from "@tau/plugins/agent-peer";
import type { Disposable, JsonValue } from "@tau/plugins";
import {
  agentJson,
  AgentProtocolError,
  parseAgentOperation,
  parseAgentSessionContext,
  sameAgentSessionContext,
} from "@tau/plugins/agent-protocol";
import { runtimeRecord } from "./validation";

export function bindAgentHostServices(
  peer: AgentProtocolPeer,
  services?: AgentHostServiceRegistry
): Disposable {
  const registrations: Disposable[] = [];
  let connection: Disposable | undefined;
  const target = (value: JsonValue, context: AgentMethodContext) => {
    const input = runtimeRecord(value, "宿主服务调用");
    const expected = parseAgentSessionContext(input.context);
    if (!sameAgentSessionContext(expected, context.execution))
      throw new AgentProtocolError("SESSION_REPLACED", "宿主服务调用的原会话上下文已失效");
    return input;
  };
  try {
    registrations.push(
      peer.register(
        { domain: "host.services", method: "describe", payloadVersion: { major: 1, minor: 0 } },
        (value, context) => {
          target(value, context);
          return agentJson(services?.describe() ?? []);
        }
      )
    );
    registrations.push(
      peer.register(
        {
          domain: "host.services",
          method: "request",
          payloadVersion: { major: 1, minor: 0 },
          replay: payload => {
            const input = runtimeRecord(payload, "宿主服务调用");
            return services?.replayPolicy(parseAgentOperation(input.operation)) ?? "retain";
          },
        },
        (value, context) => {
          const input = target(value, context);
          if (!services)
            throw new AgentProtocolError("SERVICE_UNAVAILABLE", "当前宿主没有应用服务端点");
          return services.invoke(parseAgentOperation(input.operation), {
            ...context,
            report: progress =>
              context.report({
                domain: "host.services",
                method: "progress",
                payloadVersion: { major: 1, minor: 0 },
                payload: agentJson(progress),
              }),
          });
        }
      )
    );
    connection = services?.connect(peer);
    return {
      dispose: async () => {
        const errors: unknown[] = [];
        for (const registration of [...registrations].reverse()) {
          try {
            await registration.dispose();
          } catch (error) {
            errors.push(error);
          }
        }
        try {
          await connection?.dispose();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length) throw new AggregateError(errors, "宿主服务连接清理失败");
      },
    };
  } catch (error) {
    for (const registration of registrations.reverse()) void registration.dispose();
    throw error;
  }
}
