import type { Disposable } from "./contract";
import type { JsonValue } from "./json";
import type { AgentMethodContext } from "./agent-peer";
import type { AgentProtocolErrorData } from "./agent-protocol";
export {
  assertPiVersionCompatibility,
  readAgentEngineRequirements,
  type AgentEngineRequirements,
  type AgentEngineVersions,
} from "./agent-engines.ts";

export interface AgentProtocolVersion {
  readonly major: number;
  readonly minor: number;
}

export interface AgentContractRef {
  readonly id: string;
  readonly major: number;
  readonly minMinor: number;
}

export interface AgentContractVersion {
  readonly id: string;
  readonly major: number;
  readonly minor: number;
}

export interface AgentLocalContract<T> extends AgentContractRef {
  is(value: unknown): value is T;
}

export interface AgentLocalContracts {
  describe(): readonly AgentContractVersion[];
  use<T>(contract: AgentLocalContract<T>): T;
}

export interface AgentRuntimeModuleRef {
  readonly pluginId: string;
  readonly entry: string;
  readonly revision: string;
}

export interface AgentExtensionResource {
  readonly id: string;
  readonly kind: string;
  readonly path: string;
  readonly metadata?: JsonValue;
}

export interface PreparedAgentExtension {
  readonly providerId: string;
  readonly extensionId: string;
  readonly revision: string;
  readonly configurationRevision: string;
  readonly source: JsonValue;
  readonly runtimeModule: AgentRuntimeModuleRef;
  readonly contracts: readonly AgentContractRef[];
  readonly resources: readonly AgentExtensionResource[];
}

export interface AgentProviderContext {
  readonly signal: AbortSignal;
  report(event: JsonValue): Promise<void>;
}

export interface AgentExtensionProvider {
  readonly id: string;
  list(context: AgentProviderContext): Promise<readonly PreparedAgentExtension[]>;
  prepare(
    request: {
      readonly extensionId: string;
      readonly revision?: string;
      readonly configuration: JsonValue;
    },
    context: AgentProviderContext
  ): Promise<PreparedAgentExtension>;
}

export interface PluginAgentExtensions {
  expose(definition: AgentPluginServiceDefinition): AgentPluginServiceHandle;
  runtime(
    entry: string,
    options?: { readonly signal?: AbortSignal }
  ): Promise<AgentRuntimeModuleRef>;
  register(provider: AgentExtensionProvider): Disposable;
}

export interface AgentPluginServiceRef {
  readonly kind: "tau.plugin-service.v1";
  readonly pluginId: string;
  readonly workspaceId: string;
  readonly generation: string;
  readonly method: Pick<AgentOperation, "domain" | "method" | "payloadVersion">;
}
export interface AgentPluginServiceDefinition extends Pick<
  AgentOperation,
  "domain" | "method" | "payloadVersion"
> {
  execute(payload: JsonValue, context: AgentMethodContext): JsonValue | Promise<JsonValue>;
}
export interface AgentPluginServiceHandle extends Disposable {
  readonly reference: AgentPluginServiceRef;
}

export interface AgentExtensionProviderRef {
  readonly pluginId: string;
  readonly workspaceId: string;
  readonly providerId: string;
  readonly generation: string;
}

export interface AgentRuntimeIdentity {
  readonly runtimeId: string;
  readonly generation: string;
}

export interface AgentSessionContext {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly epoch: string;
}

export interface AgentExecutionStamp extends AgentRuntimeIdentity, AgentSessionContext {
  readonly requestId: string;
  readonly runId?: string;
  readonly parentCallId?: string;
  readonly inputId?: string;
}

export interface AgentControlContext extends AgentRuntimeIdentity, AgentSessionContext {
  readonly revision: string;
}

export interface AgentRuntimeContext {
  readonly runtime: AgentRuntimeIdentity;
  readonly session: AgentSessionContext & { readonly cwd: string };
  readonly bundle: PreparedAgentExtension;
  readonly signal: AbortSignal;
  readonly services: AgentLocalContracts;
  readonly native: AgentLocalContracts;
  register(resource: Disposable): Disposable;
}

export interface AgentRuntimeModule {
  readonly apiVersion: 1;
  configure(context: AgentRuntimeContext): void | Promise<void>;
}

export interface AgentOperation {
  readonly domain: string;
  readonly method: string;
  readonly payloadVersion: AgentProtocolVersion;
  readonly payload: JsonValue;
}

export interface AgentSubmission {
  readonly requestId: string;
  readonly inputId: string;
  readonly disposition: "accepted" | "queued" | "handled";
  readonly runId?: string;
}

export interface AgentSubmissionInput {
  readonly inputId: string;
  readonly text: string;
  readonly attachments: readonly JsonValue[];
  readonly delivery: "normal" | "steer" | "followUp";
  readonly targetRunId?: string;
}

export interface AgentReturnedInput {
  readonly requestId: string;
  readonly inputId: string;
}

export interface AgentSubmissionUpdate {
  readonly execution: AgentExecutionStamp;
  readonly context: AgentSessionContext;
  readonly receipt: AgentSubmission;
  /** New nonempty phase names may be added; terminal is authoritative. */
  readonly state: string;
  readonly terminal: boolean;
  readonly delivered: boolean;
  readonly sequence: number;
  readonly failure?: AgentProtocolErrorData;
  readonly returnedInputs?: readonly AgentReturnedInput[];
}

export interface AgentCancellation {
  readonly disposition: "canceled" | "already-settled";
  readonly target: AgentSubmissionUpdate;
}

export interface AgentSessionControl {
  submit(input: AgentSubmissionInput, context: AgentExecutionStamp): Promise<AgentSubmission>;
  operate(
    operation: AgentOperation & { readonly expectedRevision?: string },
    context: AgentExecutionStamp
  ): Promise<JsonValue>;
  cancel(targetRequestId: string, context: AgentExecutionStamp): Promise<AgentCancellation>;
  status(targetRequestId: string, context: AgentExecutionStamp): Promise<AgentSubmissionUpdate>;
  wait(
    targetRequestId: string,
    context: AgentExecutionStamp,
    options?: { readonly signal?: AbortSignal }
  ): Promise<AgentSubmissionUpdate>;
}

export function defineAgentRuntimeModule(definition: AgentRuntimeModule): AgentRuntimeModule {
  return definition;
}
