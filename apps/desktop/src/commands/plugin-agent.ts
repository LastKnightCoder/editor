import type { Disposable, JsonValue } from "@tau/plugins";
import type { AgentRuntimeModuleRef } from "@tau/plugins/agent";
import { invoke } from "@/electron";
import { withModule } from "./module-init";

export function preparePluginAgentRuntime(
  owner: { pluginId: string; signal: AbortSignal },
  manifest: JsonValue,
  entry: string,
  signal: AbortSignal
): Disposable & { readonly ready: Promise<AgentRuntimeModuleRef> } {
  const id = crypto.randomUUID();
  let sent = false;
  let disposed = false;
  let releasing: Promise<void> | undefined;
  const dispose = () => {
    if (disposed) return releasing;
    disposed = true;
    owner.signal.removeEventListener("abort", cancel);
    signal.removeEventListener("abort", cancel);
    if (sent) releasing = invoke<void>("plugin-local:agent-runtime-release", id);
    return releasing;
  };
  const cancel = () => {
    void Promise.resolve(dispose()).catch(() => undefined);
  };
  owner.signal.addEventListener("abort", cancel, { once: true });
  signal.addEventListener("abort", cancel, { once: true });
  const ready = withModule("plugin-local", async () => {
    if (disposed) throw new DOMException("运行模块准备已取消", "AbortError");
    signal.throwIfAborted();
    owner.signal.throwIfAborted();
    sent = true;
    const reference = await invoke<AgentRuntimeModuleRef>("plugin-local:agent-runtime-prepare", {
      id,
      pluginId: owner.pluginId,
      manifest,
      entry,
    });
    if (disposed) throw new DOMException("运行模块准备已取消", "AbortError");
    return reference;
  });
  // 请求信号只取消准备；已返回的引用归插件激活实例所有。
  void ready.then(() => {
    if (signal !== owner.signal) signal.removeEventListener("abort", cancel);
  }, cancel);
  return { ready, dispose };
}
