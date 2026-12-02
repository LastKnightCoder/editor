import type { Disposable } from "@tau/plugins";
import type { PreparedAgentExtension } from "@tau/plugins/agent";
import type { AgentExtensionDirectory } from "@tau/plugins/agent-providers";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";

interface Registration {
  workspaceId: string;
  directory: AgentExtensionDirectory;
  ready(): Promise<void>;
}
const workspaces = new Map<string, Registration>();
interface Startup {
  readonly ready: Promise<Registration>;
}
const startups = new Map<string, Startup>();
const key = (name: string) => name.replace(/\.db$/, "");

export function beginAgentExtensions(databaseName: string): Disposable & {
  complete(): void;
  fail(error: unknown): void;
} {
  const name = key(databaseName);
  if (startups.has(name))
    throw new AgentProtocolError("PROVIDER_CONFLICT", "资料库 Agent 扩展宿主正在初始化");
  const pending = Promise.withResolvers<Registration>();
  const startup: Startup = { ready: pending.promise };
  void pending.promise.catch(() => {});
  startups.set(name, startup);
  return {
    complete() {
      const registration = workspaces.get(name);
      if (startups.get(name) !== startup || !registration)
        throw new AgentProtocolError("PROVIDER_REPLACED", "资料库 Agent 扩展初始化已失效");
      pending.resolve(registration);
    },
    fail: error => pending.reject(error),
    dispose() {
      pending.reject(new AgentProtocolError("PROVIDER_REPLACED", "资料库 Agent 扩展初始化已取消"));
      if (startups.get(name) === startup) startups.delete(name);
    },
  };
}

export function bindAgentExtensions(
  databaseName: string,
  workspaceId: string,
  directory: AgentExtensionDirectory,
  ready: () => Promise<void> = async () => {}
): Disposable {
  const name = key(databaseName);
  if (workspaces.has(name))
    throw new AgentProtocolError("PROVIDER_CONFLICT", "资料库 Agent 扩展宿主已存在");
  const registration = { workspaceId, directory, ready };
  workspaces.set(name, registration);
  console.info("[agent-extension] workspace.bound", { workspaceId });
  return {
    dispose: () => {
      if (workspaces.get(name) === registration) {
        workspaces.delete(name);
        console.info("[agent-extension] workspace.unbound", { workspaceId });
      }
    },
  };
}

/** 在入口捕获资料库，不在异步提供方返回后重新读取当前选中库。 */
export async function resolveAgentExtensions(
  databaseName: string,
  signal = new AbortController().signal
): Promise<PreparedAgentExtension[]> {
  signal.throwIfAborted();
  const name = key(databaseName);
  const initial = workspaces.get(name);
  const startup = startups.get(name);
  if (!initial && !startup) {
    console.info("[agent-extension] discovery.empty", { reason: "NO_WORKSPACE" });
    return [];
  }
  const startedAt = Date.now();
  const discoveryId = crypto.randomUUID();
  console.info("[agent-extension] discovery.start", {
    discoveryId,
    workspaceId: initial?.workspaceId,
    waitingForStartup: !!startup,
  });
  const canceled = Promise.withResolvers<never>();
  const abort = () =>
    canceled.reject(signal.reason ?? new DOMException("扩展发现已取消", "AbortError"));
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await Promise.race([
      canceled.promise,
      (async () => {
        const registration = startup ? await startup.ready : initial;
        if (!registration)
          throw new AgentProtocolError("PROVIDER_REPLACED", "资料库 Agent 扩展宿主尚未就绪");
        const { workspaceId, directory } = registration;
        const assertCurrent = () => {
          signal.throwIfAborted();
          if (workspaces.get(name) !== registration || (startup && startups.get(name) !== startup))
            throw new AgentProtocolError("PROVIDER_REPLACED", "资料库 Agent 扩展宿主已替换");
        };
        assertCurrent();
        await registration.ready();
        assertCurrent();
        const providers = directory.describe(workspaceId);
        console.info("[agent-extension] discovery.providers", {
          discoveryId,
          workspaceId,
          providerCount: providers.length,
        });
        const snapshots = await Promise.all(
          providers.map(provider =>
            directory.list(provider, {
              signal,
              report: async () => {},
            })
          )
        );
        assertCurrent();
        return snapshots.flat();
      })(),
    ]);
    console.info("[agent-extension] discovery.complete", {
      discoveryId,
      extensionCount: result.length,
      elapsedMs: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    console.warn("[agent-extension] discovery.failed", {
      discoveryId,
      canceled: signal.aborted,
      elapsedMs: Date.now() - startedAt,
      code: error instanceof AgentProtocolError ? error.code : "DISCOVERY_FAILED",
    });
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
