import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { AgentRuntimeContext, AgentRuntimeModule } from "@tau/plugins/agent";
import type { Disposable } from "@tau/plugins";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import type { AgentRuntimeModuleLoad } from "./configuration";
import { assertPiVersionCompatibility } from "@tau/plugins/agent";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { agentFailureFields } from "./log-fields";

function isModule(value: unknown): value is AgentRuntimeModule {
  return (
    !!value &&
    typeof value === "object" &&
    "apiVersion" in value &&
    value.apiVersion === 1 &&
    "configure" in value &&
    typeof value.configure === "function"
  );
}

function moduleDefinition(value: unknown): AgentRuntimeModule | undefined {
  const visited = new Set<object>();
  while (value && typeof value === "object" && !visited.has(value)) {
    if (isModule(value)) return value;
    visited.add(value);
    value = "default" in value ? value.default : undefined;
  }
  return undefined;
}

export class AgentRuntimeModules implements Disposable {
  private readonly lifetime = new AbortController();
  private readonly resources: Disposable[] = [];
  private opening: Promise<void> | undefined;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly context: Omit<AgentRuntimeContext, "bundle" | "register" | "signal"> & {
      signal: AbortSignal;
    },
    private readonly onError: (error: unknown) => void = error => console.warn(error)
  ) {}

  activate(bundles: readonly AgentRuntimeModuleLoad[]): Promise<void> {
    if (this.opening) throw new AgentProtocolError("ALREADY_INITIALIZED", "运行模块已经配置");
    this.opening = this.configure(bundles);
    return this.opening;
  }

  dispose(): Promise<void> {
    this.closing ??= this.cleanup();
    return this.closing;
  }

  private async configure(bundles: readonly AgentRuntimeModuleLoad[]): Promise<void> {
    const signal = AbortSignal.any([this.context.signal, this.lifetime.signal]);
    signal.throwIfAborted();
    for (const load of bundles) {
      const bundle = load.bundle;
      signal.throwIfAborted();
      const startedAt = Date.now();
      const fields = {
        ...this.context.runtime,
        sessionId: this.context.session.sessionId,
        workspaceId: this.context.session.workspaceId,
        epoch: this.context.session.epoch,
        pluginId: bundle.runtimeModule.pluginId,
        providerId: bundle.providerId,
        extensionId: bundle.extensionId,
        revision: bundle.runtimeModule.revision,
        extensionRevision: bundle.revision,
        entry: bundle.runtimeModule.entry,
      };
      console.info("[agent-extension] module.configure.start", {
        ...fields,
        contractCount: bundle.contracts.length,
        resourceCount: bundle.resources.length,
        piVersion: VERSION,
        requiredPi: load.engines?.pi ?? null,
      });
      if (load.engines || bundle.contracts.some(contract => contract.id === "tau.engine.pi")) {
        try {
          assertPiVersionCompatibility(load.engines?.pi, VERSION);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          console.warn("[agent-extension] module.configure.skipped", {
            ...fields,
            reason: "PI_VERSION_INCOMPATIBLE",
            piVersion: VERSION,
            requiredPi: load.engines?.pi ?? null,
          });
          this.onError(
            new AgentProtocolError(
              "PI_VERSION_INCOMPATIBLE",
              `已跳过 Pi 扩展 ${bundle.runtimeModule.pluginId}/${bundle.extensionId}：${error.message}`,
              "not-started",
              false,
              {
                required: load.engines?.pi ?? null,
                actual: VERSION,
                pluginId: bundle.runtimeModule.pluginId,
                extensionId: bundle.extensionId,
              }
            )
          );
          continue;
        }
      }
      let phase = "contracts";
      try {
        for (const contract of bundle.contracts) {
          if (
            ![...this.context.services.describe(), ...this.context.native.describe()].some(
              version =>
                version.id === contract.id &&
                version.major === contract.major &&
                version.minor >= contract.minMinor
            )
          )
            throw new AgentProtocolError(
              "CONTRACT_UNAVAILABLE",
              "运行模块依赖的契约不可用",
              "not-started",
              false,
              { ...contract, extensionId: bundle.extensionId }
            );
        }
        phase = "import";
        const loaded: unknown = await import(
          /* @vite-ignore */ pathToFileURL(resolve(load.entry)).href
        );
        const definition = moduleDefinition(loaded);
        if (!definition)
          throw new AgentProtocolError(
            "INVALID_RUNTIME_MODULE",
            "运行入口缺少兼容的 AgentRuntimeModule",
            "not-started",
            false,
            {
              pluginId: bundle.runtimeModule.pluginId,
              extensionId: bundle.extensionId,
              revision: bundle.revision,
            }
          );
        signal.throwIfAborted();
        const context = this.context;
        phase = "configure";
        await definition.configure({
          get runtime() {
            return context.runtime;
          },
          get session() {
            return context.session;
          },
          bundle,
          signal,
          services: context.services,
          native: context.native,
          register: resource => {
            signal.throwIfAborted();
            if (!resource || typeof resource.dispose !== "function")
              throw new AgentProtocolError("INVALID_RESOURCE", "运行模块资源缺少 dispose");
            let closing: Promise<void> | undefined;
            const owned = {
              dispose: () =>
                (closing ??= Promise.resolve().then(async () => {
                  const startedAt = Date.now();
                  console.info("[agent-extension] module.resource.dispose.start", fields);
                  try {
                    await resource.dispose();
                    console.info("[agent-extension] module.resource.dispose.complete", {
                      ...fields,
                      elapsedMs: Date.now() - startedAt,
                    });
                  } catch (error) {
                    console.warn("[agent-extension] module.resource.dispose.failed", {
                      ...fields,
                      ...agentFailureFields(error),
                      elapsedMs: Date.now() - startedAt,
                    });
                    throw error;
                  }
                })),
            };
            this.resources.push(owned);
            return owned;
          },
        });
        signal.throwIfAborted();
        console.info("[agent-extension] module.configure.ready", {
          ...fields,
          elapsedMs: Date.now() - startedAt,
        });
      } catch (error) {
        console.warn("[agent-extension] module.configure.failed", {
          ...fields,
          phase,
          canceled: signal.aborted,
          elapsedMs: Date.now() - startedAt,
          ...agentFailureFields(error),
        });
        throw error;
      }
    }
  }

  private async cleanup(): Promise<void> {
    const startedAt = Date.now();
    console.info("[agent-extension] modules.dispose.start", {
      ...this.context.runtime,
      sessionId: this.context.session.sessionId,
      resourceCount: this.resources.length,
    });
    this.lifetime.abort();
    try {
      await this.opening;
    } catch {
      // Opening already reports its failure; acquired resources still need disposal.
    }
    const errors: unknown[] = [];
    for (const resource of this.resources.splice(0).reverse()) {
      try {
        await resource.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    const fields = {
      ...this.context.runtime,
      sessionId: this.context.session.sessionId,
      errorCount: errors.length,
      elapsedMs: Date.now() - startedAt,
    };
    if (errors.length) {
      console.warn("[agent-extension] modules.dispose.failed", fields);
      throw new AggregateError(errors, "运行模块清理失败");
    }
    console.info("[agent-extension] modules.dispose.complete", fields);
  }
}
