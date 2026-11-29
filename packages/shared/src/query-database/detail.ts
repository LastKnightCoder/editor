import { parseTaskKey } from "../task-assistant/contracts";
import type { QueryColumn, QueryDetailTarget, QueryEntityRef, QueryValue } from "./types";

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const entityKinds = new Set(["card", "article", "document", "diary", "diary-moment"]);
function entityKind(
  value: unknown
): value is Exclude<QueryEntityRef, { kind: "table-row" }>["kind"] {
  return typeof value === "string" && entityKinds.has(value);
}

export function readQueryDetailTarget(value: unknown): QueryDetailTarget | null {
  if (value === null) return null;
  if (!object(value) || !object(value.ref)) throw new Error("详情目标需要有效的 kind 和 ref");
  const ref = value.ref;
  if (value.kind === "content") {
    if (!positive(ref.contentId) || !positive(ref.createdAt))
      throw new Error("正文详情需要有效的 contentId 和 createdAt");
    return { kind: "content", ref: { contentId: ref.contentId, createdAt: ref.createdAt } };
  }
  if (value.kind === "task") {
    if (typeof ref.key !== "string" || ref.key.length > 2000 || !parseTaskKey(ref.key))
      throw new Error("任务详情需要有效的任务身份");
    return { kind: "task", ref: { key: ref.key } };
  }
  if (value.kind !== "entity") throw new Error("不支持的详情目标类型");
  const createdAt = ref.createdAt;
  if (createdAt !== undefined && !positive(createdAt)) throw new Error("详情来源的创建时间无效");
  const time = createdAt === undefined ? {} : { createdAt };
  if (ref.kind === "table-row") {
    if (
      !positive(ref.tableId) ||
      typeof ref.rowId !== "string" ||
      !ref.rowId ||
      ref.rowId.length > 2000
    )
      throw new Error("数据库行详情需要有效的 tableId 和 rowId");
    return {
      kind: "entity",
      ref: { kind: "table-row", tableId: ref.tableId, rowId: ref.rowId, ...time },
    };
  }
  if (
    !entityKind(ref.kind) ||
    typeof ref.id !== "string" ||
    !/^[1-9]\d*$/.test(ref.id) ||
    !positive(Number(ref.id))
  )
    throw new Error("详情来源的类型或编号无效");
  return {
    kind: "entity",
    ref: { kind: ref.kind, id: ref.id, ...time },
  };
}

export function legacyQueryDetail(
  columns: readonly QueryColumn[],
  values: Record<string, QueryValue>
): QueryDetailTarget | null {
  const candidates = new Map<string, QueryDetailTarget>();
  for (const column of columns) {
    const value = values[column.key];
    if (column.type !== "entity" || !object(value)) continue;
    const kind = value.kind === "project-item" ? "document" : value.kind;
    if (!entityKind(kind)) continue;
    try {
      const target = readQueryDetailTarget({
        kind: "entity",
        ref: {
          kind,
          id: String(value.id),
          ...(value.createdAt == null ? {} : { createdAt: value.createdAt }),
        },
      });
      if (target) candidates.set(JSON.stringify(target), target);
    } catch {
      // 旧 entity 值可用于显示；身份不足时不能据此打开可写正文。
    }
  }
  return candidates.size === 1 ? ([...candidates.values()][0] ?? null) : null;
}
