import * as Y from "yjs";
import {
  canonicalJson,
  nativeValue,
  readObject,
  readReference,
  referenceKey,
  orderedValueReferences,
  mapJsonPath,
  sqlValue,
  type FieldValue,
  type ReplicaValueCodec,
  type SqlValue,
  type ValueReference,
} from "@tau/db-schema/replication";

type RecordValue = Record<string, unknown> & { id: string };
interface TableValue {
  columns: RecordValue[];
  rows: RecordValue[];
}
interface ColumnSchema {
  type: string;
  epoch: string;
  config?: unknown;
  validation?: unknown;
}
const schemaKeys = new Set(["type", "config", "validation"]);
const roots = ["columns", "rows", "column-order", "row-order"];
type RecordKind = "columns" | "rows";
function part(doc: Y.Doc, kind: RecordKind, id: string, slot: "record" | "properties" | "cells") {
  return doc.getMap<unknown>(canonicalJson([kind, id, slot]));
}

function assertJson(value: unknown): void {
  if (value === null || ["string", "boolean"].includes(typeof value)) return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    value.forEach(assertJson);
    return;
  }
  if (
    value &&
    typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    Object.values(value).forEach(assertJson);
    return;
  }
  throw new Error("表格属性或单元格不是 JSON 值");
}

function records(value: SqlValue | undefined): RecordValue[] {
  if (value?.kind !== "text") throw new Error("表格行列要求 JSON 文本");
  const input: unknown = JSON.parse(value.value);
  if (!Array.isArray(input)) throw new Error("表格行列要求数组");
  const seen = new Set<string>();
  return input.map(input => {
    const item = readObject(input),
      id = item.id;
    if (typeof id !== "string" || !id || seen.has(id)) throw new Error("表格行列身份重复或无效");
    canonicalJson(item);
    seen.add(id);
    return { ...item, id };
  });
}
function table(values: readonly SqlValue[]): TableValue {
  if (values.length !== 2) throw new Error("表格类型需要列与行两个字段");
  const columns = records(values[0]),
    rows = records(values[1]);
  for (const column of columns)
    if (
      typeof column.type !== "string" ||
      !column.type ||
      ["id", "detailContentId"].includes(column.id)
    )
      throw new Error("表格列类型或保留身份无效");
  return { columns, rows };
}
function bytes(value: FieldValue): Uint8Array {
  if (value.kind !== "values" || value.values.length !== 2 || value.values[1]?.kind !== "null")
    throw new Error("表格共享状态编码无效");
  const first = value.values[0];
  if (first?.kind !== "blob") throw new Error("表格共享状态要求二进制");
  const bytes = nativeValue(first);
  if (!(bytes instanceof Uint8Array)) throw new Error("表格共享状态无效");
  return bytes;
}
function document(value?: FieldValue, allowReferences = false): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  try {
    if (value) Y.applyUpdate(doc, bytes(value));
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("表格缺少前置共享结构");
    for (const key of [...doc.share.keys()]) {
      if (roots.includes(key)) continue;
      if (allowReferences && key === "references") continue;
      const name: unknown = JSON.parse(key);
      if (
        !Array.isArray(name) ||
        name.length !== 3 ||
        (name[0] !== "columns" && name[0] !== "rows") ||
        typeof name[1] !== "string" ||
        !name[1] ||
        !["record", "properties", ...(name[0] === "rows" ? ["cells"] : [])].includes(name[2]) ||
        canonicalJson(name) !== key ||
        doc.getMap<boolean>(name[0]).get(name[1]) !== true
      )
        throw new Error("表格共享根类型无效");
    }
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
function encoded(doc: Y.Doc, vector?: Uint8Array): FieldValue {
  return { kind: "values", values: [sqlValue(Y.encodeStateAsUpdate(doc, vector)), sqlValue(null)] };
}
function schema(column: Y.Map<unknown>): ColumnSchema {
  const value = readObject(column.get("schema"));
  assertJson(value);
  if (
    typeof value.type !== "string" ||
    !value.type ||
    typeof value.epoch !== "string" ||
    !value.epoch ||
    Object.keys(value).some(key => !["type", "epoch", "config", "validation"].includes(key))
  )
    throw new Error("表格列模式无效");
  canonicalJson(value);
  return { ...value, type: value.type, epoch: value.epoch };
}
function checkedRecords(doc: Y.Doc, kind: RecordKind): Map<string, Y.Map<unknown>> {
  const items = new Map<string, Y.Map<unknown>>();
  const allowed = kind === "columns" ? ["alive", "schema"] : ["alive"];
  for (const [id, marker] of doc.getMap<boolean>(kind)) {
    const item = part(doc, kind, id, "record");
    if (
      !id ||
      marker !== true ||
      typeof item.get("alive") !== "boolean" ||
      [...item.keys()].some(key => !allowed.includes(key))
    )
      throw new Error("表格记录结构无效");
    const properties = part(doc, kind, id, "properties");
    if (
      properties.has("id") ||
      (kind === "columns" && [...properties.keys()].some(key => schemaKeys.has(key)))
    )
      throw new Error("表格记录属性越界");
    for (const value of properties.values()) assertJson(value);
    if (kind === "columns") {
      if (["id", "detailContentId"].includes(id)) throw new Error("表格列使用了保留身份");
      schema(item);
    } else {
      const cells = part(doc, kind, id, "cells");
      for (const [key, value] of cells) {
        const slot: unknown = JSON.parse(key);
        if (
          !Array.isArray(slot) ||
          slot.length !== 2 ||
          slot.some(part => typeof part !== "string" || !part)
        )
          throw new Error("表格单元格槽位无效");
        assertJson(value);
      }
    }
    items.set(id, item);
  }
  return items;
}
function order(doc: Y.Doc, kind: "columns" | "rows"): Y.Array<string> {
  const order = doc.getArray<string>(kind === "columns" ? "column-order" : "row-order");
  for (const id of order) if (typeof id !== "string" || !id) throw new Error("表格顺序身份无效");
  return order;
}
function ordered(
  doc: Y.Doc,
  kind: RecordKind,
  items: ReadonlyMap<string, Y.Map<unknown>>
): string[] {
  const seen = new Set<string>(),
    ids: string[] = [];
  for (const id of order(doc, kind).toArray().reverse()) {
    if (!items.has(id)) throw new Error("表格顺序缺少记录");
    if (seen.has(id)) continue;
    seen.add(id);
    if (items.get(id)?.get("alive") === true) ids.push(id);
  }
  for (const [id, item] of items)
    if (item.get("alive") === true && !seen.has(id)) throw new Error("表格存活记录缺少顺序");
  return ids.reverse();
}
function project(doc: Y.Doc): TableValue {
  const columns = checkedRecords(doc, "columns"),
    rows = checkedRecords(doc, "rows");
  const columnIds = ordered(doc, "columns", columns);
  return {
    columns: columnIds.map(id => {
      const item = columns.get(id);
      if (!item) throw new Error("表格列不存在");
      const descriptor = Object.fromEntries(
        Object.entries(schema(item)).filter(([key]) => key !== "epoch")
      );
      return { ...Object.fromEntries(part(doc, "columns", id, "properties")), ...descriptor, id };
    }),
    rows: ordered(doc, "rows", rows).map(id => {
      const item = rows.get(id);
      if (!item) throw new Error("表格行不存在");
      const value: RecordValue = { ...Object.fromEntries(part(doc, "rows", id, "properties")), id },
        cells = part(doc, "rows", id, "cells");
      for (const columnId of columnIds) {
        const column = columns.get(columnId);
        if (!column) throw new Error("表格列不存在");
        const key = canonicalJson([columnId, schema(column).epoch]);
        if (cells.has(key))
          Object.defineProperty(value, columnId, {
            value: cells.get(key),
            enumerable: true,
            configurable: true,
            writable: true,
          });
      }
      return value;
    }),
  };
}
function properties(target: Y.Map<unknown>, value: Record<string, unknown>): void {
  for (const key of target.keys()) if (!Object.hasOwn(value, key)) target.delete(key);
  for (const [key, item] of Object.entries(value))
    if (!target.has(key) || canonicalJson(target.get(key)) !== canonicalJson(item))
      target.set(key, item);
}
function reconcileOrder(order: Y.Array<string>, wanted: readonly string[]): void {
  const original = order.toArray(),
    last = new Map(original.map((id, index) => [id, index])),
    keys = new Set(wanted);
  for (let index = original.length - 1; index >= 0; index--)
    if (!keys.has(original[index] ?? "") || last.get(original[index] ?? "") !== index)
      order.delete(index, 1);
  const current = order.toArray();
  for (const [index, id] of wanted.entries()) {
    if (current[index] === id) continue;
    const existing = current.indexOf(id, index + 1);
    if (existing >= 0) {
      order.delete(existing, 1);
      current.splice(existing, 1);
    }
    order.insert(index, [id]);
    current.splice(index, 0, id);
  }
}
function acquire(doc: Y.Doc, id: string, kind: RecordKind): Y.Map<unknown> {
  const items = doc.getMap<boolean>(kind),
    item = part(doc, kind, id, "record");
  if (!items.has(id)) items.set(id, true);
  // 编辑已有行不重写生命期，离线旧编辑因此不能撤销另一端的删除。
  if (item.get("alive") !== true) item.set("alive", true);
  return item;
}
function releaseMissing(doc: Y.Doc, kind: RecordKind, values: readonly RecordValue[]): void {
  const wanted = new Set(values.map(value => value.id));
  for (const id of doc.getMap<boolean>(kind).keys()) {
    const item = part(doc, kind, id, "record");
    if (!wanted.has(id) && item.get("alive") === true) item.set("alive", false);
  }
}

/** 行列生命期、顺序和单元格分别合并；换列类型后旧类型输入保留在原槽位中。 */
function createTableCodec(allowReferences = false): ReplicaValueCodec {
  return {
    fromSql(values, previous, context) {
      const value = table(values),
        doc = document(previous, allowReferences);
      try {
        if (previous) project(doc);
        const vector = Y.encodeStateVector(doc),
          columns = doc.getMap<boolean>("columns");
        doc.transact(() => {
          releaseMissing(doc, "columns", value.columns);
          for (const column of value.columns) {
            const item = acquire(doc, column.id, "columns"),
              old = item.has("schema") ? schema(item) : undefined;
            const descriptor: ColumnSchema = {
              type: String(column.type),
              epoch:
                old && old.type === column.type
                  ? old.epoch
                  : canonicalJson([old ? context.event : "initial", column.id, column.type]),
              ...Object.fromEntries(
                Object.entries(column).filter(([key]) => key === "config" || key === "validation")
              ),
            };
            if (!old || canonicalJson(old) !== canonicalJson(descriptor))
              item.set("schema", descriptor);
            properties(
              part(doc, "columns", column.id, "properties"),
              Object.fromEntries(
                Object.entries(column).filter(([key]) => key !== "id" && !schemaKeys.has(key))
              )
            );
          }
          releaseMissing(doc, "rows", value.rows);
          const knownColumns = new Set(columns.keys());
          for (const row of value.rows) {
            acquire(doc, row.id, "rows");
            const cells = part(doc, "rows", row.id, "cells");
            properties(
              part(doc, "rows", row.id, "properties"),
              Object.fromEntries(
                Object.entries(row).filter(([key]) => key !== "id" && !knownColumns.has(key))
              )
            );
            for (const column of value.columns) {
              const record = part(doc, "columns", column.id, "record");
              const key = canonicalJson([column.id, schema(record).epoch]);
              if (!Object.hasOwn(row, column.id)) {
                if (cells.has(key)) cells.delete(key);
              } else if (
                !cells.has(key) ||
                canonicalJson(cells.get(key)) !== canonicalJson(row[column.id])
              )
                cells.set(key, row[column.id]);
            }
          }
          reconcileOrder(
            order(doc, "columns"),
            value.columns.map(column => column.id)
          );
          reconcileOrder(
            order(doc, "rows"),
            value.rows.map(row => row.id)
          );
        });
        return encoded(doc, vector);
      } finally {
        doc.destroy();
      }
    },
    toSql(value) {
      const doc = document(value, allowReferences);
      try {
        const value = project(doc);
        return [sqlValue(canonicalJson(value.columns)), sqlValue(canonicalJson(value.rows))];
      } finally {
        doc.destroy();
      }
    },
    merge(left, right) {
      return {
        kind: "values",
        values: [sqlValue(Y.mergeUpdates([bytes(left), bytes(right)])), sqlValue(null)],
      };
    },
    normalizeSql(values) {
      const value = table(values);
      return [sqlValue(canonicalJson(value.columns)), sqlValue(canonicalJson(value.rows))];
    },
  };
}

export const tableReplicaCodec = createTableCodec();

/** 字段路径来自宿主 model；共同状态只保存可移植身份及其耐久持有。 */
export function tableReferenceReplicaCodec(
  definitions: Readonly<Record<string, readonly (readonly string[])[]>>,
  knownTypes?: readonly string[]
): ReplicaValueCodec {
  const base = createTableCodec(true);
  const contentPaths = Object.fromEntries(
    Object.entries(definitions).map(([type, paths]) => {
      if (
        !type ||
        !paths.length ||
        paths.some(
          path =>
            path[0] !== "value" || path.length < 2 || path.some(part => typeof part !== "string")
        )
      )
        throw new Error("表格字段正文路径无效");
      return [type, paths.map(path => [...path])];
    })
  );
  const supported = knownTypes && new Set(knownTypes);
  const assertType = (type: string) => {
    if (supported && !supported.has(type)) throw new Error(`表格字段类型尚未接管: ${type}`);
  };
  const marker = (value: unknown): ValueReference | undefined => {
    if (value === null || value === 0) return;
    const raw = readObject(value),
      target = readReference(raw.$tauRef);
    if (Object.keys(raw).length !== 2 || raw.$type !== "number" || target.table !== "contents")
      throw new Error("表格正文引用不是可移植数字身份");
    return { target, required: true };
  };
  const storedReferences = (doc: Y.Doc): ValueReference[] => {
    const result: ValueReference[] = [];
    for (const [key, value] of doc.getMap<unknown>("references")) {
      const target = readReference(value);
      if (target.table !== "contents" || referenceKey(target) !== key)
        throw new Error("表格耐久引用身份无效");
      result.push({ target, required: true });
    }
    return orderedValueReferences(result);
  };
  const currentReferences = (doc: Y.Doc): ValueReference[] => {
    const references: ValueReference[] = [];
    const collect = (value: unknown) => {
      const ref = marker(value);
      if (ref) references.push(ref);
      return value;
    };
    for (const rowId of doc.getMap<boolean>("rows").keys()) {
      const props = part(doc, "rows", rowId, "properties");
      if (props.has("detailContentId")) collect(props.get("detailContentId"));
      for (const [key, value] of part(doc, "rows", rowId, "cells")) {
        const slot = JSON.parse(key) as unknown[];
        if (typeof slot[1] !== "string") throw new Error("表格单元格类型槽位缺失");
        const epoch: unknown = JSON.parse(slot[1]);
        if (
          !Array.isArray(epoch) ||
          epoch.length !== 3 ||
          epoch[1] !== slot[0] ||
          typeof epoch[2] !== "string"
        )
          throw new Error("表格单元格类型槽位无效");
        for (const path of contentPaths[epoch[2]] ?? []) mapJsonPath({ value }, path, collect);
      }
    }
    return orderedValueReferences(references);
  };
  const validate = (doc: Y.Doc) => {
    const projection = project(doc);
    for (const id of doc.getMap<boolean>("columns").keys())
      assertType(schema(part(doc, "columns", id, "record")).type);
    const references = storedReferences(doc),
      known = new Set(references.map(reference => referenceKey(reference.target)));
    for (const reference of currentReferences(doc))
      if (!known.has(referenceKey(reference.target))) throw new Error("表格正文引用缺少耐久持有");
    return { references, projection };
  };
  return {
    ...base,
    sqlReferences(values) {
      const value = table(values);
      for (const column of value.columns) {
        assertType(String(column.type));
        if (column.id === "*" && contentPaths[String(column.type)]?.length)
          throw new Error("正文引用列不能使用通配路径身份");
      }
      return [
        {
          column: 1,
          definitions: [
            {
              path: ["*", "detailContentId"],
              targetTable: "contents",
              required: true,
              emptyValues: [0],
            },
            ...value.columns.flatMap(column =>
              (contentPaths[String(column.type)] ?? []).map(path => ({
                path: ["*", column.id, ...path.slice(1)],
                targetTable: "contents",
                required: true,
                emptyValues: [0],
              }))
            ),
          ],
        },
      ];
    },
    fromSql(values, previous, context) {
      const delta = base.fromSql(values, previous, context),
        complete = previous ? base.merge(previous, delta) : delta,
        doc = document(complete, true);
      try {
        const vector = Y.encodeStateVector(doc),
          refs = doc.getMap<unknown>("references");
        for (const reference of currentReferences(doc)) {
          const key = referenceKey(reference.target),
            old = refs.get(key);
          if (old !== undefined && canonicalJson(old) !== canonicalJson(reference.target))
            throw new Error("表格耐久引用身份发生变化");
          if (!refs.has(key)) refs.set(key, reference.target);
        }
        validate(doc);
        return base.merge(delta, encoded(doc, vector));
      } finally {
        doc.destroy();
      }
    },
    toSql(value) {
      const doc = document(value, true);
      try {
        const { projection } = validate(doc);
        return [
          sqlValue(canonicalJson(projection.columns)),
          sqlValue(canonicalJson(projection.rows)),
        ];
      } finally {
        doc.destroy();
      }
    },
    references(value) {
      const doc = document(value, true);
      try {
        return validate(doc).references;
      } finally {
        doc.destroy();
      }
    },
    merge(left, right) {
      const merged = base.merge(left, right),
        before = new Y.Doc({ gc: false }),
        after = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(before, bytes(left));
        Y.applyUpdate(after, bytes(merged));
        if (!after.store.pendingStructs && !after.store.pendingDs) {
          const next = new Set(
            validate(after).references.map(reference => referenceKey(reference.target))
          );
          for (const reference of storedReferences(before))
            if (!next.has(referenceKey(reference.target)))
              throw new Error("表格耐久引用不能物理移除");
        }
        return merged;
      } finally {
        before.destroy();
        after.destroy();
      }
    },
  };
}
