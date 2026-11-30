import { AgentProtocolPeer } from "@tau/plugins/agent-peer";
import { AGENT_PROTOCOL_VERSION, agentJson } from "@tau/plugins/agent-protocol";
import type { Disposable } from "@tau/plugins";
import { parseAgentRuntimeBootstrap } from "../modules/agent-runtime/process";

const parent = process.parentPort;
if (!parent && !process.send) throw new Error("Agent 运行容器必须由宿主启动");
let peer: AgentProtocolPeer | undefined;
let controller: { dispose(): Promise<void> } | undefined;
let disconnecting = false;

async function send(value: unknown): Promise<void> {
  const message = agentJson(value);
  if (parent) {
    parent.postMessage(message);
    return;
  }
  if (!process.send || !process.connected) throw new Error("Agent 宿主连接已断开");
  if (!message || typeof message !== "object") throw new Error("Agent 消息必须是对象");
  await new Promise<void>((resolve, reject) => {
    process.send?.(message, undefined, undefined, (error: Error | null) =>
      error ? reject(error) : resolve()
    );
  });
}

function subscribe(listener: (value: unknown) => void): Disposable {
  if (parent) {
    const receive = (event: { data: unknown }) => listener(event.data);
    parent.on("message", receive);
    return {
      dispose() {
        parent.off("message", receive);
      },
    };
  }
  process.on("message", listener);
  return {
    dispose() {
      process.off("message", listener);
    },
  };
}

async function boot(value: unknown): Promise<void> {
  const bootstrap = parseAgentRuntimeBootstrap(value);
  process.chdir(bootstrap.cwd);
  process.env.PI_CODING_AGENT_DIR = bootstrap.agentDir;
  peer = new AgentProtocolPeer({
    identity: bootstrap.identity,
    session: bootstrap.session,
    transport: { postMessage: send, subscribe },
    onError: error => console.error("[agent-runtime]", error.message),
  });
  const { AgentRuntimeController } = await import("../modules/agent-runtime/controller");
  controller = new AgentRuntimeController(peer, bootstrap);
  await peer.emit({
    domain: "runtime",
    method: "bootstrapped",
    payloadVersion: AGENT_PROTOCOL_VERSION,
    payload: { pid: process.pid },
  });
}

const bootstrapSubscription = subscribe(value => {
  void bootstrapSubscription.dispose();
  void boot(value).catch(error => {
    console.error(
      "[agent-runtime] bootstrap failed",
      error instanceof Error ? error.message : "unknown"
    );
    process.exit(1);
  });
});

function disconnected(): void {
  if (disconnecting) return;
  disconnecting = true;
  const forceExit = setTimeout(() => process.exit(1), 5000);
  forceExit.unref();
  void (async () => {
    await peer?.dispose();
    await controller?.dispose();
  })()
    .catch(error =>
      console.error(
        "[agent-runtime] disconnect cleanup failed",
        error instanceof Error ? error.message : "unknown"
      )
    )
    .finally(() => process.exit(0));
}

process.once("disconnect", disconnected);
void send({ type: "agent-runtime-ready", version: AGENT_PROTOCOL_VERSION }).catch(error => {
  console.error("[agent-runtime] ready failed", error instanceof Error ? error.message : "unknown");
  process.exit(1);
});
