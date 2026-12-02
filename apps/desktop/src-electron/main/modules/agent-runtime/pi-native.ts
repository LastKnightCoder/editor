import * as sdk from "@earendil-works/pi-coding-agent";
import type {
  PiNativePort,
  PiResourceContribution,
  PiResourceOptions,
} from "@tau/plugins/agent-pi";
import type { Disposable } from "@tau/plugins";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type ResourceOptions = PiResourceOptions;
type ReadyHandler = Parameters<PiNativePort["onSessionReady"]>[0];

/** 引擎契约保存真实 SDK 和资源工厂；不在容器外重建 ExtensionAPI。 */
export class PiNativeBinding implements PiNativePort, Disposable {
  readonly sdk = sdk;
  private readonly configurations = new Set<{
    configure(options: ResourceOptions): ResourceOptions;
  }>();
  private readonly ready = new Set<{ handler: ReadyHandler }>();
  private assembling = true;
  private closed = false;

  contributeResources(input: PiResourceContribution): Disposable {
    const contribution = {
      extensionPaths: [...(input.extensionPaths ?? [])],
      extensionFactories: [...(input.extensionFactories ?? [])],
      skillPaths: [...(input.skillPaths ?? [])],
      promptPaths: [...(input.promptPaths ?? [])],
      themePaths: [...(input.themePaths ?? [])],
      contextPaths: [...(input.contextPaths ?? [])],
    };
    return this.configureResources(options => {
      const contexts = options.agentsFilesOverride;
      return {
        ...options,
        additionalExtensionPaths: [
          ...(options.additionalExtensionPaths ?? []),
          ...contribution.extensionPaths,
        ],
        extensionFactories: [
          ...(options.extensionFactories ?? []),
          ...contribution.extensionFactories,
        ],
        additionalSkillPaths: [...(options.additionalSkillPaths ?? []), ...contribution.skillPaths],
        additionalPromptTemplatePaths: [
          ...(options.additionalPromptTemplatePaths ?? []),
          ...contribution.promptPaths,
        ],
        additionalThemePaths: [...(options.additionalThemePaths ?? []), ...contribution.themePaths],
        ...(contribution.contextPaths.length
          ? {
              agentsFilesOverride: base => {
                const current = contexts ? contexts(base) : base;
                return {
                  agentsFiles: [
                    ...current.agentsFiles,
                    ...contribution.contextPaths.map(file => {
                      const path = resolve(options.cwd, file);
                      return { path, content: readFileSync(path, "utf8") };
                    }),
                  ],
                };
              },
            }
          : {}),
      };
    });
  }

  configureResources(configure: (options: ResourceOptions) => ResourceOptions): Disposable {
    this.assertOpen();
    if (!this.assembling)
      throw new AgentProtocolError(
        "CONFIGURATION_COMPLETE",
        "资源装配已完成，请在运行模块 configure 中贡献资源"
      );
    const registration = { configure };
    this.configurations.add(registration);
    return {
      dispose: () => {
        this.configurations.delete(registration);
      },
    };
  }

  onSessionReady(handler: ReadyHandler): Disposable {
    this.assertOpen();
    const registration = { handler };
    this.ready.add(registration);
    return {
      dispose: () => {
        this.ready.delete(registration);
      },
    };
  }

  resources(options: ResourceOptions): ResourceOptions {
    this.assertOpen();
    this.assembling = false;
    for (const registration of this.configurations) options = registration.configure(options);
    return options;
  }

  async sessionReady(runtime: sdk.AgentSessionRuntime): Promise<void> {
    this.assertOpen();
    for (const registration of [...this.ready]) {
      this.assertOpen();
      if (this.ready.has(registration))
        await registration.handler({ session: runtime.session, runtime });
    }
  }

  dispose(): void {
    this.closed = true;
    this.configurations.clear();
    this.ready.clear();
  }

  private assertOpen(): void {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "Pi 原生绑定已关闭");
  }
}
