import type { AgentRuntimeContext } from "@tau/plugins/agent";
import { AgentLocalContractRegistry } from "@tau/plugins/agent-contracts";
import {
  agentRpc,
  agentHostServices,
  createAgentHostServices,
  type AgentRpcService,
} from "@tau/plugins/agent-services";
import { piNative } from "@tau/plugins/agent-pi";
import type { AgentProtocolPeer } from "@tau/plugins/agent-peer";
import type { Disposable } from "@tau/plugins";
import { AgentRuntimeModules } from "./modules";
import { PiNativeBinding } from "./pi-native";
import { agentBlobs } from "@tau/plugins/agent-blobs";
import { createAgentBlobServices } from "@tau/plugins/agent-blob-client";
import { agentJson } from "@tau/plugins/agent-protocol";
import { agentPluginServices, createAgentPluginServices } from "@tau/plugins/agent-plugin-services";
import {
  agentSessionControl,
  type AgentSessionControlService,
} from "@tau/plugins/agent-submissions";

export class AgentModuleScope implements Disposable {
  readonly native = new AgentLocalContractRegistry();
  readonly services = new AgentLocalContractRegistry();
  readonly pi = new PiNativeBinding();
  readonly modules: AgentRuntimeModules;
  private readonly blobs: ReturnType<typeof createAgentBlobServices>;
  private readonly lifetime = new AbortController();
  private closing: Promise<void> | undefined;

  constructor(
    context: Pick<AgentRuntimeContext, "runtime" | "session">,
    peer: AgentProtocolPeer,
    parent: AbortSignal,
    control?: (signal: AbortSignal) => AgentSessionControlService,
    onError?: (error: unknown) => void
  ) {
    const signal = AbortSignal.any([parent, this.lifetime.signal]);
    const rpc: AgentRpcService = {
      get context() {
        return peer.sessionContext;
      },
      request(operation, options) {
        return peer.forSession().request(operation, {
          ...options,
          signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
        });
      },
      emit(operation, options) {
        return peer.forSession().emit(operation, {
          ...options,
          signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
        });
      },
    };
    this.native.register({ id: piNative.id, major: piNative.major, minor: 0 }, this.pi);
    this.services.register({ id: agentRpc.id, major: agentRpc.major, minor: 0 }, rpc);
    if (control)
      this.services.register({ id: agentSessionControl.id, major: 1, minor: 0 }, control(signal));
    const host = createAgentHostServices(rpc);
    this.services.register(
      { id: agentPluginServices.id, major: agentPluginServices.major, minor: 0 },
      createAgentPluginServices(host)
    );
    this.blobs = createAgentBlobServices(host, operation =>
      peer.forSession().request(
        {
          domain: "host.services",
          method: "request",
          payloadVersion: { major: 1, minor: 0 },
          payload: agentJson({ context: peer.sessionContext, operation }),
        },
        { binding: "runtime" }
      )
    );
    this.services.register({ id: agentBlobs.id, major: agentBlobs.major, minor: 0 }, this.blobs);
    this.services.register(
      { id: agentHostServices.id, major: agentHostServices.major, minor: 0 },
      host
    );
    this.modules = new AgentRuntimeModules(
      {
        get runtime() {
          return context.runtime;
        },
        get session() {
          return context.session;
        },
        native: this.native,
        services: this.services,
        signal,
      },
      onError
    );
  }

  dispose(): Promise<void> {
    this.closing ??= this.cleanup();
    return this.closing;
  }

  private async cleanup(): Promise<void> {
    this.lifetime.abort();
    const errors: unknown[] = [];
    for (const resource of [this.modules, this.blobs, this.pi, this.services, this.native]) {
      try {
        await resource.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "原生模块作用域清理失败");
  }
}
