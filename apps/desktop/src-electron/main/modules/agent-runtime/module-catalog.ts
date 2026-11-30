import { join } from "node:path";
import type { Disposable } from "@tau/plugins";
import type { AgentRuntimeModuleRef, AgentEngineRequirements } from "@tau/plugins/agent";
import { agentJson, AgentProtocolError } from "@tau/plugins/agent-protocol";
import { readApplicationPluginManifest } from "@tau/plugins/unified";
import { AgentArtifactStore, type AgentArtifactLease } from "./artifacts";

export interface AgentRuntimePackageLease extends Disposable {
  readonly modules: readonly AgentRuntimeModuleRef[];
}

export interface AgentRuntimeModuleLease extends Disposable {
  readonly engines?: AgentEngineRequirements;
  readonly reference: AgentRuntimeModuleRef;
  readonly entry: string;
  readonly directory: string;
}

interface PackageRecord {
  engines?: AgentEngineRequirements;
  pluginId: string;
  pin: AgentArtifactLease;
  entries: Set<string>;
  references: number;
}

function key(pluginId: string, revision: string): string {
  return JSON.stringify([pluginId, revision]);
}

/** 逻辑模块引用始终指向同一份代码，生产者注销与在途进程引用分别释放。 */
export class AgentRuntimeModuleCatalog implements Disposable {
  private readonly packages = new Map<string, PackageRecord>();
  private readonly lifetime = new AbortController();
  private readonly pending = new Set<Promise<AgentRuntimePackageLease>>();
  private closing: Promise<void> | undefined;

  constructor(private readonly artifacts: AgentArtifactStore) {}

  registerPackage(
    source: { directory: string; manifest: unknown },
    options: { signal?: AbortSignal; ownerSignal?: AbortSignal } = {}
  ): Promise<AgentRuntimePackageLease> {
    const pending = this.prepare(source, options);
    this.pending.add(pending);
    void pending.then(
      () => this.pending.delete(pending),
      () => this.pending.delete(pending)
    );
    return pending;
  }

  acquire(
    reference: AgentRuntimeModuleRef,
    options: { signal?: AbortSignal } = {}
  ): AgentRuntimeModuleLease {
    this.assertOpen();
    options.signal?.throwIfAborted();
    const current = this.packages.get(key(reference.pluginId, reference.revision));
    if (!current)
      throw new AgentProtocolError("MODULE_REVISION_UNAVAILABLE", "指定模块版本已释放或尚未准备");
    if (!current.entries.has(reference.entry))
      throw new AgentProtocolError("MODULE_ENTRY_UNAVAILABLE", "模块入口不属于指定版本");
    current.references++;
    console.info("[agent-extension] module.lease.acquire", {
      ...reference,
      references: current.references,
    });
    let disposed = false;
    return Object.freeze({
      ...(current.engines ? { engines: current.engines } : {}),
      reference: Object.freeze({
        pluginId: current.pluginId,
        revision: current.pin.digest,
        entry: reference.entry,
      }),
      entry: join(current.pin.directory, reference.entry),
      directory: current.pin.directory,
      dispose: () => {
        if (!disposed) {
          disposed = true;
          this.release(current);
        }
      },
    });
  }

  dispose(): Promise<void> {
    this.closing ??= this.cleanup();
    return this.closing;
  }

  private async prepare(
    source: { directory: string; manifest: unknown },
    options: { signal?: AbortSignal; ownerSignal?: AbortSignal }
  ): Promise<AgentRuntimePackageLease> {
    this.assertOpen();
    const owner = options.ownerSignal
      ? AbortSignal.any([this.lifetime.signal, options.ownerSignal])
      : this.lifetime.signal;
    const signal = options.signal ? AbortSignal.any([owner, options.signal]) : owner;
    signal.throwIfAborted();
    const manifest = readApplicationPluginManifest(agentJson(source.manifest));
    if (!("agent" in manifest) || !manifest.agent)
      throw new AgentProtocolError("INVALID_RUNTIME_PACKAGE", "插件包没有 Agent 运行模块声明");
    const pin = await this.artifacts.acquire(
      {
        identity: JSON.stringify(manifest),
        directory: source.directory,
        files: Object.fromEntries(
          Object.entries(manifest.integrity).map(([path, sha256]) => [path, { sha256 }])
        ),
      },
      { signal }
    );
    let release: (() => void) | undefined;
    try {
      this.assertOpen();
      signal.throwIfAborted();
      const packageKey = key(manifest.id, pin.digest);
      let current = this.packages.get(packageKey);
      if (current) pin.dispose();
      else {
        current = {
          engines: manifest.agent.engines,
          pluginId: manifest.id,
          pin,
          entries: new Set(manifest.agent.modules),
          references: 0,
        };
        this.packages.set(packageKey, current);
      }
      const captured = current;
      captured.references++;
      console.info("[agent-extension] package.snapshot.ready", {
        pluginId: manifest.id,
        revision: pin.digest,
        reused: current.pin !== pin,
        moduleCount: captured.entries.size,
        fileCount: Object.keys(manifest.integrity).length,
        references: captured.references,
      });
      let disposed = false;
      release = () => {
        if (!disposed) {
          disposed = true;
          owner.removeEventListener("abort", dispose);
          this.release(captured);
        }
      };
      const dispose = () => release?.();
      owner.addEventListener("abort", dispose, { once: true });
      return Object.freeze({
        modules: Object.freeze(
          [...captured.entries].map(entry =>
            Object.freeze({ pluginId: captured.pluginId, entry, revision: captured.pin.digest })
          )
        ),
        dispose,
      });
    } catch (error) {
      if (release) release();
      else pin.dispose();
      throw error;
    }
  }

  private release(current: PackageRecord): void {
    current.references--;
    console.info("[agent-extension] module.lease.release", {
      pluginId: current.pluginId,
      revision: current.pin.digest,
      references: current.references,
      releasedSnapshot: current.references === 0,
    });
    if (current.references) return;
    const packageKey = key(current.pluginId, current.pin.digest);
    if (this.packages.get(packageKey) === current) this.packages.delete(packageKey);
    current.pin.dispose();
  }

  private async cleanup(): Promise<void> {
    this.lifetime.abort();
    await Promise.allSettled([...this.pending]);
  }

  private assertOpen(): void {
    if (this.lifetime.signal.aborted)
      throw new AgentProtocolError("SESSION_CLOSED", "运行模块目录已关闭");
  }
}
