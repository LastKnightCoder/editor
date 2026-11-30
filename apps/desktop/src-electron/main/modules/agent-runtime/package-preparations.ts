import type { AgentRuntimeModuleRef } from "@tau/plugins/agent";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import { AgentRuntimeModuleCatalog, type AgentRuntimePackageLease } from "./module-catalog";
import { agentFailureFields } from "./log-fields";

interface Preparation {
  readonly controller: AbortController;
  lease?: AgentRuntimePackageLease;
}

/** 准备请求先占有身份，窗口释放和迟到的文件复制不会重新登记旧版本。 */
export class AgentRuntimePackagePreparations {
  private readonly owners = new Map<number, Map<string, Preparation>>();

  constructor(private readonly catalog: AgentRuntimeModuleCatalog) {}

  async prepare(
    owner: number,
    id: string,
    source: { directory: string; manifest: unknown },
    entry: string
  ): Promise<AgentRuntimeModuleRef> {
    if (typeof id !== "string" || !id.trim() || typeof entry !== "string" || !entry.trim())
      throw new AgentProtocolError("INVALID_ARGUMENT", "运行模块准备请求无效");
    let requests = this.owners.get(owner);
    if (!requests) this.owners.set(owner, (requests = new Map()));
    if (requests.has(id))
      throw new AgentProtocolError("REQUEST_CONFLICT", "运行模块准备请求已存在");
    const preparation: Preparation = { controller: new AbortController() };
    requests.set(id, preparation);
    const startedAt = Date.now();
    console.info("[agent-extension] package.prepare.start", { owner, requestId: id, entry });
    try {
      const lease = await this.catalog.registerPackage(source, {
        ownerSignal: preparation.controller.signal,
      });
      preparation.lease = lease;
      preparation.controller.signal.throwIfAborted();
      const reference = lease.modules.find(module => module.entry === entry);
      if (!reference)
        throw new AgentProtocolError("MODULE_ENTRY_UNAVAILABLE", "入口不属于插件声明的运行模块");
      console.info("[agent-extension] package.prepare.ready", {
        owner,
        requestId: id,
        ...reference,
        elapsedMs: Date.now() - startedAt,
      });
      return reference;
    } catch (error) {
      console.warn("[agent-extension] package.prepare.failed", {
        owner,
        requestId: id,
        entry,
        canceled: preparation.controller.signal.aborted,
        elapsedMs: Date.now() - startedAt,
        ...agentFailureFields(error),
      });
      if (requests.get(id) === preparation) this.release(owner, id);
      preparation.lease?.dispose();
      throw error;
    }
  }

  release(owner: number, id?: string): void {
    const requests = this.owners.get(owner);
    if (!requests) return;
    const pending = id === undefined ? [...requests] : [[id, requests.get(id)] as const];
    for (const [key, preparation] of pending) {
      if (!preparation) continue;
      console.info("[agent-extension] package.prepare.release", {
        owner,
        requestId: key,
        prepared: !!preparation.lease,
      });
      requests.delete(key);
      preparation.controller.abort();
      preparation.lease?.dispose();
    }
    if (!requests.size) this.owners.delete(owner);
  }
}
