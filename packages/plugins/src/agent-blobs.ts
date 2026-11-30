import type { AgentRuntimeIdentity, AgentSessionContext, AgentLocalContract } from "./agent";
import {
  AgentProtocolError,
  parseAgentRuntimeIdentity,
  parseAgentSessionContext,
} from "./agent-protocol";

export interface AgentBlobOwner extends AgentRuntimeIdentity, AgentSessionContext {}
export interface AgentBlobReference {
  readonly kind: "tau.blob.v1";
  readonly id: string;
  readonly leaseId: string;
  readonly owner: AgentBlobOwner;
  readonly size: number;
  readonly type: string;
  readonly name?: string;
  readonly lastModified?: number;
}
export interface AgentBlobOptions {
  readonly signal?: AbortSignal;
}
export interface AgentBlobHandle {
  readonly reference: AgentBlobReference;
  stream(options?: AgentBlobOptions): ReadableStream<Uint8Array>;
  toBlob(options?: AgentBlobOptions): Promise<Blob>;
  retain(options?: AgentBlobOptions): Promise<AgentBlobHandle>;
  dispose(): Promise<void>;
}
export interface AgentBlobScope {
  put(blob: Blob, options?: AgentBlobOptions): Promise<AgentBlobHandle>;
  adopt(reference: AgentBlobReference, options?: AgentBlobOptions): Promise<AgentBlobHandle>;
  retain(reference: AgentBlobReference, options?: AgentBlobOptions): Promise<AgentBlobHandle>;
}
export interface AgentBlobServices {
  forSession(context: AgentSessionContext): AgentBlobScope;
}
export const agentBlobs: AgentLocalContract<AgentBlobServices> = Object.freeze({
  id: "tau.services.blobs",
  major: 1,
  minMinor: 0,
  is(value: unknown): value is AgentBlobServices {
    return (
      !!value &&
      typeof value === "object" &&
      "forSession" in value &&
      typeof value.forSession === "function"
    );
  },
});

export function parseAgentBlobReference(value: unknown): AgentBlobReference {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_BLOB_REFERENCE", "二进制资源引用无效");
  const input = value as Record<string, unknown>;
  if (
    input.kind !== "tau.blob.v1" ||
    typeof input.id !== "string" ||
    !input.id ||
    typeof input.leaseId !== "string" ||
    !input.leaseId ||
    !Number.isSafeInteger(input.size) ||
    (input.size as number) < 0 ||
    typeof input.type !== "string" ||
    (input.name !== undefined && typeof input.name !== "string") ||
    (input.lastModified !== undefined && !Number.isFinite(input.lastModified))
  )
    throw new AgentProtocolError("INVALID_BLOB_REFERENCE", "二进制资源引用字段无效");
  return Object.freeze({
    kind: "tau.blob.v1",
    id: input.id,
    leaseId: input.leaseId,
    owner: Object.freeze({
      ...parseAgentRuntimeIdentity(input.owner),
      ...parseAgentSessionContext(input.owner),
    }),
    size: input.size as number,
    type: input.type,
    ...(typeof input.name === "string" ? { name: input.name } : {}),
    ...(typeof input.lastModified === "number" ? { lastModified: input.lastModified } : {}),
  });
}
