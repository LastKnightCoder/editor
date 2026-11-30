import type { PluginContext, JsonValue } from "@tau/plugins";
import type { PreparedAgentExtension, AgentRuntimeModuleRef } from "@tau/plugins/agent";
import { agentJson } from "@tau/plugins/agent-protocol";
import {
  object,
  text,
  parseSelections,
  parseInstalledPackage,
  parseInstallRequest,
  parseInstallJobs,
  type InstallJob,
  type PackageSelection,
} from "./model";

export class PiPackageManager {
  private changes = Promise.resolve();
  constructor(
    private readonly context: Pick<PluginContext, "signal" | "storage" | "backend">,
    private readonly runtimeModule: AgentRuntimeModuleRef
  ) {}

  async selections(): Promise<PackageSelection[]> {
    return parseSelections(await this.context.storage.get("packages"));
  }

  private change(update: (current: PackageSelection[]) => PackageSelection[]): Promise<void> {
    const pending = this.changes.then(async () => {
      this.context.signal.throwIfAborted();
      const next = update(await this.selections());
      this.context.signal.throwIfAborted();
      await this.context.storage.set("packages", agentJson(next));
    });
    this.changes = pending.catch(() => {});
    return pending;
  }

  /** 资料库里记下的安装任务：离页、重启后据此向后台查询真实状态。 */
  async jobs(): Promise<InstallJob[]> {
    return parseInstallJobs(await this.context.storage.get("install-jobs"));
  }

  private changeJobs(update: (current: InstallJob[]) => InstallJob[]): Promise<void> {
    const pending = this.changes.then(async () => {
      this.context.signal.throwIfAborted();
      const next = update(await this.jobs());
      await this.context.storage.set("install-jobs", agentJson(next));
    });
    this.changes = pending.catch(() => {});
    return pending;
  }

  /** 只清掉任务记录，不动已安装内容。 */
  dismiss(operationId: string): Promise<void> {
    return this.changeJobs(current => current.filter(job => job.operationId !== operationId));
  }

  async start(input: JsonValue) {
    const value = object(input),
      operationId = text(value.operationId),
      request = parseInstallRequest(value);
    const job: InstallJob = {
      operationId,
      ...request,
      ...(value.replace === undefined ? {} : { replace: text(value.replace) }),
      createdAt: Date.now(),
    };
    await this.changeJobs(current =>
      current.some(item => item.operationId === operationId) ? current : [...current, job]
    );
    return this.context.backend.call("install", agentJson({ operationId, ...request }), {
      signal: this.context.signal,
    });
  }

  async apply(input: JsonValue) {
    const value = object(input),
      operationId = text(value.operationId),
      request = parseInstallRequest(value);
    const status = object(
      await this.context.backend.call("status", agentJson({ operationId, request }), {
        signal: this.context.signal,
      })
    );
    if (status.state !== "completed") throw new Error("安装尚未完成");
    const installed = parseInstalledPackage(status.package);
    await this.context.backend.call("inspect", agentJson(installed), {
      signal: this.context.signal,
    });
    const replace = value.replace === undefined ? undefined : text(value.replace);
    await this.change(current => {
      if (current.some(item => item.package.installationId === installed.installationId))
        return current;
      const selection = { package: installed, spec: request.spec, enabled: true };
      const target =
        replace ??
        current.find(item => JSON.stringify(item.spec) === JSON.stringify(request.spec))?.package
          .installationId;
      if (!target) return [...current, selection];
      if (!current.some(item => item.package.installationId === target))
        throw new Error("原扩展来源已被移除");
      return current.map(item =>
        item.package.installationId === target ? { ...selection, enabled: item.enabled } : item
      );
    });
    await this.dismiss(operationId);
    console.info("[pi-extension] selection.applied", {
      operationId,
      installationId: installed.installationId,
      revision: installed.revision,
      replacing: replace !== undefined,
    });
    return agentJson(installed);
  }

  async edit(input: JsonValue) {
    const value = object(input),
      installationId = text(value.installationId);
    if (value.remove !== true && typeof value.enabled !== "boolean")
      throw new Error("需要启用状态或移除操作");
    await this.change(current => {
      if (!current.some(item => item.package.installationId === installationId))
        throw new Error("扩展来源已被移除");
      return value.remove === true
        ? current.filter(item => item.package.installationId !== installationId)
        : current.map(item =>
            item.package.installationId === installationId
              ? { ...item, enabled: value.enabled as boolean }
              : item
          );
    });
    console.info("[pi-extension] selection.changed", {
      installationId,
      removed: value.remove === true,
      ...(typeof value.enabled === "boolean" ? { enabled: value.enabled } : {}),
    });
    return null;
  }

  /** 撤销移除：把原选择放回，本地副本在移除时并未删除。 */
  restore(selection: PackageSelection): Promise<void> {
    return this.change(current =>
      current.some(item => item.package.installationId === selection.package.installationId)
        ? current
        : [...current, selection]
    );
  }

  async bundles(signal: AbortSignal): Promise<PreparedAgentExtension[]> {
    const selected = (await this.selections()).filter(item => item.enabled);
    return Promise.all(
      selected.map(async item => {
        await this.context.backend.call("inspect", agentJson(item.package), { signal });
        return {
          providerId: "packages",
          extensionId: item.package.installationId,
          revision: item.package.revision,
          configurationRevision: item.package.revision,
          runtimeModule: this.runtimeModule,
          source: agentJson(item.package),
          contracts: [{ id: "tau.engine.pi", major: 1, minMinor: 0 }],
          resources: [],
        };
      })
    );
  }
}
