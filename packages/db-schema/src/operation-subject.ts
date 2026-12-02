import { readObject, readReference, readText } from "./replication/value";

export interface OperationPreparationProgress {
  readonly phase: "idle" | "prepared" | "migration-required";
  readonly afterId: string;
  readonly hasMore: boolean;
  readonly prepared: number;
  readonly recovered: number;
}

export function validateOperationSubject(input: unknown): void {
  if (input === null) return;
  const value = readObject(input);
  if (value.v !== 1 || typeof value.kind !== "string") throw new Error("活动目标格式不兼容");
  if (value.kind === "legacy-digest") {
    readText(value.source);
    if (
      typeof value.key !== "string" ||
      !/^[0-9a-f]{64}$/.test(value.key) ||
      Object.keys(value).sort().join(",") !== "key,kind,source,v"
    )
      throw new Error("历史活动地址摘要无效");
  } else if (value.kind === "entity") {
    const table = readText(value.table);
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new Error("活动目标表无效");
    if (typeof value.target === "string") {
      if (!value.target || value.target.includes("\0")) throw new Error("活动目标地址无效");
    } else {
      const target = readObject(value.target),
        ref = readReference(target.$tauRef);
      if (ref.table !== table || target.$type !== "string" || Object.keys(target).length !== 2)
        throw new Error("活动目标引用与类型不符");
    }
    if (Object.keys(value).sort().join(",") !== "kind,table,target,v")
      throw new Error("活动目标包含未知字段");
  } else if (value.kind === "legacy" || value.kind === "unresolved" || value.kind === "scope") {
    if (value.kind !== "scope") readText(value.source);
    if (
      Object.keys(value).sort().join(",") !==
      (value.kind === "scope" ? "key,kind,v" : "key,kind,source,v")
    )
      throw new Error("活动目标包含未知字段");
    if (
      !Array.isArray(value.key) ||
      value.key.length !== 4 ||
      value.key.some(item => typeof item !== "string")
    )
      throw new Error("历史活动原始地址无效");
    if (
      !["null", "integer", "real", "text", "blob"].includes(value.key[0]) ||
      !["null", "integer", "real", "text", "blob"].includes(value.key[2]) ||
      !value.key.filter((_item, index) => index % 2).every(item => /^(?:[0-9A-F]{2})*$/.test(item))
    )
      throw new Error("历史活动地址字节无效");
  } else throw new Error("活动目标类型未知");
}
