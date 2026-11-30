import type {
  AgentSession,
  AgentSessionRuntime,
  CreateAgentSessionServicesOptions,
  InlineExtension,
} from "@earendil-works/pi-coding-agent";

interface PiNativeDisposable {
  dispose(): void | Promise<void>;
}

export interface PiResourceContribution {
  readonly extensionPaths?: readonly string[];
  readonly extensionFactories?: readonly InlineExtension[];
  readonly skillPaths?: readonly string[];
  readonly promptPaths?: readonly string[];
  readonly themePaths?: readonly string[];
  readonly contextPaths?: readonly string[];
}

export interface PiNativePort {
  readonly sdk: typeof import("@earendil-works/pi-coding-agent");
  contributeResources(input: PiResourceContribution): PiNativeDisposable;
  configureResources(
    configure: (options: PiResourceOptions) => PiResourceOptions
  ): PiNativeDisposable;
  onSessionReady(
    handler: (input: {
      session: AgentSession;
      runtime: AgentSessionRuntime;
    }) => void | Promise<void>
  ): PiNativeDisposable;
}

export type PiResourceOptions = NonNullable<
  CreateAgentSessionServicesOptions["resourceLoaderOptions"]
> & { cwd: string; agentDir: string };

export const piNative = Object.freeze({
  id: "tau.engine.pi",
  major: 1,
  minMinor: 0,
  is(value: unknown): value is PiNativePort {
    return (
      !!value &&
      typeof value === "object" &&
      "sdk" in value &&
      !!value.sdk &&
      typeof value.sdk === "object" &&
      "AgentSessionRuntime" in value.sdk &&
      typeof value.sdk.AgentSessionRuntime === "function" &&
      "contributeResources" in value &&
      typeof value.contributeResources === "function" &&
      "configureResources" in value &&
      typeof value.configureResources === "function" &&
      "onSessionReady" in value &&
      typeof value.onSessionReady === "function"
    );
  },
});
