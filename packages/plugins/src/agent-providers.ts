import type {
  AgentExtensionProvider,
  AgentExtensionProviderRef,
  AgentProviderContext,
  PreparedAgentExtension,
} from "./agent";
import type { Disposable } from "./contract";
import { AgentProtocolError, agentJson } from "./agent-protocol";
import { parsePreparedAgentExtension } from "./agent-bundle";

interface Owner {
  pluginId: string;
  workspaceId: string;
  signal: AbortSignal;
}
interface Provider {
  identity: AgentExtensionProviderRef;
  implementation: AgentExtensionProvider;
  signal: AbortSignal;
  dispose(): void;
}

function key(
  reference: Pick<AgentExtensionProviderRef, "workspaceId" | "pluginId" | "providerId">
): string {
  return JSON.stringify([reference.workspaceId, reference.pluginId, reference.providerId]);
}

export class AgentExtensionDirectory implements Disposable {
  private readonly providers = new Map<string, Provider>();
  private closed = false;

  register(owner: Owner, definition: AgentExtensionProvider): Disposable {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "扩展提供方目录已关闭");
    owner.signal.throwIfAborted();
    if (
      !owner.pluginId.trim() ||
      !owner.workspaceId.trim() ||
      typeof definition.id !== "string" ||
      !definition.id.trim() ||
      typeof definition.list !== "function" ||
      typeof definition.prepare !== "function"
    )
      throw new AgentProtocolError("INVALID_PROVIDER", "扩展提供方定义无效");
    const identity = Object.freeze({
      pluginId: owner.pluginId,
      workspaceId: owner.workspaceId,
      providerId: definition.id,
      generation: crypto.randomUUID(),
    });
    const providerKey = key(identity);
    if (this.providers.has(providerKey))
      throw new AgentProtocolError("PROVIDER_CONFLICT", "扩展提供方已注册");
    const lifetime = new AbortController();
    const registration: Provider = {
      identity,
      signal: AbortSignal.any([owner.signal, lifetime.signal]),
      implementation: {
        id: definition.id,
        list: definition.list.bind(definition),
        prepare: definition.prepare.bind(definition),
      },
      dispose: () => {
        if (!lifetime.signal.aborted)
          console.info("[agent-extension] provider.unregistered", identity);
        if (this.providers.get(providerKey) === registration) this.providers.delete(providerKey);
        lifetime.abort();
        owner.signal.removeEventListener("abort", registration.dispose);
      },
    };
    this.providers.set(providerKey, registration);
    console.info("[agent-extension] provider.registered", identity);
    owner.signal.addEventListener("abort", registration.dispose, { once: true });
    return { dispose: registration.dispose };
  }

  describe(workspaceId: string): readonly AgentExtensionProviderRef[] {
    return [...this.providers.values()]
      .filter(provider => provider.identity.workspaceId === workspaceId && !provider.signal.aborted)
      .map(provider => ({ ...provider.identity }));
  }

  list(
    reference: AgentExtensionProviderRef,
    context: AgentProviderContext
  ): Promise<readonly PreparedAgentExtension[]> {
    return this.invoke(reference, context, "list", async (provider, context, callId) => {
      const result = await provider.list(context);
      if (!Array.isArray(result))
        throw new AgentProtocolError("INVALID_PROVIDER_RESULT", "提供方扩展列表无效");
      console.info("[agent-extension] provider.list.result", {
        ...reference,
        callId,
        extensionCount: result.length,
      });
      return result.map(value => this.bundle(reference, value));
    });
  }

  prepare(
    reference: AgentExtensionProviderRef,
    request: Parameters<AgentExtensionProvider["prepare"]>[0],
    context: AgentProviderContext
  ): Promise<PreparedAgentExtension> {
    const input = { ...request, configuration: agentJson(request.configuration) };
    return this.invoke(reference, context, "prepare", async (provider, context, callId) => {
      const result = this.bundle(reference, await provider.prepare(input, context));
      if (
        result.extensionId !== input.extensionId ||
        (input.revision !== undefined && result.revision !== input.revision)
      )
        throw new AgentProtocolError(
          "EXTENSION_REVISION_CONFLICT",
          "提供方返回的扩展身份或版本与请求不符"
        );
      console.info("[agent-extension] provider.prepare.result", {
        ...reference,
        callId,
        extensionId: result.extensionId,
        revision: result.revision,
        moduleRevision: result.runtimeModule.revision,
      });
      return result;
    });
  }

  dispose(): void {
    this.closed = true;
    for (const provider of this.providers.values()) provider.dispose();
  }

  private bundle(reference: AgentExtensionProviderRef, value: unknown): PreparedAgentExtension {
    const bundle = parsePreparedAgentExtension(value);
    if (
      bundle.providerId !== reference.providerId ||
      bundle.runtimeModule.pluginId !== reference.pluginId
    )
      throw new AgentProtocolError("PROVIDER_IDENTITY_MISMATCH", "扩展包不属于当前提供方或插件");
    return bundle;
  }

  private async invoke<T>(
    reference: AgentExtensionProviderRef,
    context: AgentProviderContext,
    operation: "list" | "prepare",
    run: (
      provider: AgentExtensionProvider,
      context: AgentProviderContext,
      callId: string
    ) => Promise<T>
  ): Promise<T> {
    const startedAt = Date.now();
    const fields = { ...reference, operation, callId: crypto.randomUUID() };
    console.info("[agent-extension] provider.call.start", fields);
    const registration = this.providers.get(key(reference));
    if (!registration || registration.identity.generation !== reference.generation) {
      console.warn("[agent-extension] provider.call.rejected", {
        ...fields,
        code: "PROVIDER_REPLACED",
      });
      throw new AgentProtocolError("PROVIDER_REPLACED", "原扩展提供方已停用或替换");
    }
    const signal = AbortSignal.any([registration.signal, context.signal]);
    signal.throwIfAborted();
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (this.providers.get(key(reference)) !== registration)
        throw new AgentProtocolError("PROVIDER_REPLACED", "原扩展提供方已替换");
    };
    let rejectCanceled: (error: Error) => void = () => {};
    const canceled = new Promise<never>((_resolve, reject) => {
      rejectCanceled = reject;
    });
    const abort = () =>
      rejectCanceled(
        new AgentProtocolError("ABORTED", "扩展准备已取消，候选版本未发布", "unknown")
      );
    signal.addEventListener("abort", abort, { once: true });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => {
          assertCurrent();
          return run(
            registration.implementation,
            {
              signal,
              report: event => {
                assertCurrent();
                return context.report(agentJson(event));
              },
            },
            fields.callId
          );
        }),
        canceled,
      ]);
      assertCurrent();
      console.info("[agent-extension] provider.call.complete", {
        ...fields,
        elapsedMs: Date.now() - startedAt,
      });
      return result;
    } catch (error) {
      console.warn("[agent-extension] provider.call.failed", {
        ...fields,
        canceled: signal.aborted,
        elapsedMs: Date.now() - startedAt,
        code: error instanceof AgentProtocolError ? error.code : "PROVIDER_FAILED",
      });
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}
