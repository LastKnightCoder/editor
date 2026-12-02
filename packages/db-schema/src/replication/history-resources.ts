import { readObject, readReference } from "./value";

export interface HistoryResourceSet {
  readonly payloadHash: string;
  readonly stateHash: string | null;
  readonly resources: readonly string[];
  readonly unresolved: readonly string[];
}
const sha = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function validateHistoryResourceSet(input: unknown): void {
  const value = readObject(input);
  if (
    Object.keys(value).sort().join(",") !== "payloadHash,resources,stateHash,unresolved" ||
    !sha(value.payloadHash) ||
    (value.stateHash !== null && !sha(value.stateHash)) ||
    !Array.isArray(value.resources) ||
    !Array.isArray(value.unresolved)
  )
    throw new Error("历史资源清单格式无效");
  for (const resource of value.resources) {
    if (sha(resource)) continue;
    const marker = readObject(resource),
      reference = readReference(marker.$tauRef);
    if (
      Object.keys(marker).sort().join(",") !== "$tauRef,$type" ||
      marker.$type !== "string" ||
      reference.table !== "resource_blobs"
    )
      throw new Error("历史资源清单的目标无效");
  }
  if (
    !value.unresolved.every(sha) ||
    new Set(value.unresolved).size !== value.unresolved.length ||
    new Set(value.resources.map(resource => JSON.stringify(resource))).size !==
      value.resources.length
  )
    throw new Error("历史资源清单包含重复或无效的材料");
}

export function readHistoryResourceSet(input: unknown): HistoryResourceSet {
  validateHistoryResourceSet(input);
  const value = readObject(input);
  if (
    !Array.isArray(value.resources) ||
    !value.resources.every(sha) ||
    !Array.isArray(value.unresolved) ||
    !value.unresolved.every(sha) ||
    !sha(value.payloadHash) ||
    (value.stateHash !== null && !sha(value.stateHash))
  )
    throw new Error("历史资源清单尚未物化为本机值");
  return {
    payloadHash: value.payloadHash,
    stateHash: value.stateHash,
    resources: value.resources,
    unresolved: value.unresolved,
  };
}
