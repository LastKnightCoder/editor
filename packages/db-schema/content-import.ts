export type ImportProperty =
  | null
  | boolean
  | number
  | string
  | ImportProperty[]
  | { [key: string]: ImportProperty };
export interface ContentImportMetadata {
  createdAt?: number;
  updatedAt?: number;
  properties?: Record<string, ImportProperty>;
}
export interface ContentImportOrigin extends ContentImportMetadata {
  importerId: string;
  sourceId: string;
}
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function property(value: unknown, depth = 0): ImportProperty {
  if (depth > 12) throw new Error("来源信息嵌套过深");
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => property(item, depth + 1));
  if (object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const result: Record<string, ImportProperty> = Object.create(null);
    for (const [key, item] of Object.entries(value)) result[key] = property(item, depth + 1);
    return result;
  }
  throw new Error("来源信息必须为有限的 JSON 数据");
}
export function validateContentImportMetadata(value: unknown): ContentImportMetadata {
  if (!object(value)) throw new Error("无效的导入来源信息");
  const result: ContentImportMetadata = {};
  for (const key of ["createdAt", "updatedAt"] as const) {
    const time = value[key];
    if (time === undefined) continue;
    if (
      typeof time !== "number" ||
      !Number.isSafeInteger(time) ||
      time < -8640000000000000 ||
      time > 8640000000000000
    )
      throw new Error("无效的来源时间");
    result[key] = time;
  }
  if (value.properties !== undefined) {
    if (!object(value.properties)) throw new Error("无效的来源属性");
    const parsed = property(value.properties);
    if (!object(parsed)) throw new Error("无效的来源属性");
    result.properties = parsed as Record<string, ImportProperty>;
  }
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > 256 * 1024)
    throw new Error("来源信息超过 256 KiB 预算");
  return result;
}
export function validateContentImportOrigin(value: unknown): ContentImportOrigin {
  if (
    !object(value) ||
    typeof value.importerId !== "string" ||
    !value.importerId ||
    value.importerId.length > 256 ||
    typeof value.sourceId !== "string" ||
    !value.sourceId ||
    value.sourceId.length > 4096 ||
    value.sourceId.includes("\0")
  )
    throw new Error("无效的导入来源身份");
  return {
    importerId: value.importerId,
    sourceId: value.sourceId,
    ...validateContentImportMetadata(value),
  };
}
