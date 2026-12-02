import * as Y from "yjs";
import { historyPayloadReplicaCodec } from "./replica-history-payload";
import { createHistoryResourceAdmission } from "./replica-history-resources";
import { tableReplicaCodec } from "./replica-table";
export { tableReplicaCodec } from "./replica-table";
import diff from "fast-diff";
import {
  jsonObjectReplicaCodec,
  occurrenceStateReplicaCodec,
  occurrenceRecordReplicaCodec,
} from "./replica-json-object";
export {
  jsonObjectReplicaCodec,
  occurrenceStateReplicaCodec,
  occurrenceRecordReplicaCodec,
} from "./replica-json-object";
import { jsonValueReplicaCodec, immutableJsonValueReplicaCodec } from "./replica-json-value";
export { jsonValueReplicaCodec, immutableJsonValueReplicaCodec } from "./replica-json-value";
import {
  assertStableDocumentIdentity,
  readNodeDocument,
  collectNodeDocumentResources,
} from "./node-document";
import { collectNodeDocumentEntityReferences } from "./content-entity-references";
import {
  canonicalJson,
  nativeValue,
  readObject,
  readReference,
  sqlValue,
  resourceReferenceId,
  RESOURCE_REFERENCE_PREFIX,
  validateHistoryResourceSet,
} from "@tau/db-schema/replication";
import { readPomodoroCalendarPlan } from "@tau/db-schema/pomodoro";
import { validateOperationSubject } from "@tau/db-schema/src/operation-subject";
import type {
  FieldValue,
  ReplicaCodecs,
  ReplicaValueCodec,
  SqlValue,
} from "@tau/db-schema/replication";

function one(value: FieldValue): SqlValue {
  if (value.kind !== "values" || value.values.length !== 1 || !value.values[0])
    throw new Error("合并值必须为单列");
  return value.values[0];
}
function sqlText(values: readonly SqlValue[]): string {
  const value = values[0];
  if (values.length !== 1 || value?.kind !== "text") throw new Error("合并列要求文本");
  return value.value;
}
function wireText(value: FieldValue): string {
  return sqlText([one(value)]);
}
const textValue = (value: unknown): FieldValue => ({
  kind: "values",
  values: [{ kind: "text", value: canonicalJson(value) }],
});
function update(value: FieldValue): Uint8Array {
  const input = one(value);
  if (input.kind !== "blob") throw new Error("Yjs 状态要求二进制");
  const bytes = nativeValue(input);
  if (!(bytes instanceof Uint8Array)) throw new Error("Yjs 状态无效");
  return bytes;
}
function document(value?: FieldValue): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  try {
    if (value) Y.applyUpdate(doc, update(value));
    if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("Yjs 状态缺少前置结构");
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
const encoded = (doc: Y.Doc, vector?: Uint8Array): FieldValue => ({
  kind: "values",
  values: [sqlValue(Y.encodeStateAsUpdate(doc, vector))],
});

export const yjsTextReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous) {
    const next = sqlText(values),
      doc = document(previous);
    try {
      const text = doc.getText("value");
      const before = Y.encodeStateVector(doc);
      let offset = 0;
      doc.transact(() => {
        for (const [operation, content] of diff(text.toString(), next)) {
          if (operation === 0) offset += content.length;
          else if (operation === -1) text.delete(offset, content.length);
          else {
            text.insert(offset, content);
            offset += content.length;
          }
        }
      });
      return encoded(doc, before);
    } finally {
      doc.destroy();
    }
  },
  toSql(value) {
    const doc = document(value);
    try {
      return [{ kind: "text", value: doc.getText("value").toString() }];
    } finally {
      doc.destroy();
    }
  },
  merge(left, right) {
    return { kind: "values", values: [sqlValue(Y.mergeUpdates([update(left), update(right)]))] };
  },
};
export const yjsUpdateReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous) {
    const value: FieldValue = { kind: "values", values };
    const doc = document(value);
    let prior: Y.Doc | undefined;
    try {
      prior = document(previous);
      return encoded(doc, Y.encodeStateVector(prior));
    } finally {
      prior?.destroy();
      doc.destroy();
    }
  },
  toSql(value) {
    const doc = document(value);
    try {
      return [sqlValue(Y.encodeStateAsUpdate(doc))];
    } finally {
      doc.destroy();
    }
  },
  merge: yjsTextReplicaCodec.merge,
  normalizeSql(values) {
    return yjsUpdateReplicaCodec.toSql({ kind: "values", values });
  },
};

/** 复制增量不能把另一个基线伪装成当前正文，即使可见 JSON 相同。 */
export const nodeDocumentReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous, context) {
    const value: FieldValue = { kind: "values", values };
    nodeDocumentReplicaCodec.toSql(value);
    if (previous) nodeDocumentReplicaCodec.merge(previous, value);
    return yjsUpdateReplicaCodec.fromSql(values, previous, context);
  },
  toSql(value) {
    const doc = document(value);
    try {
      readNodeDocument(doc);
      return [sqlValue(Y.encodeStateAsUpdate(doc))];
    } finally {
      doc.destroy();
    }
  },
  merge(left, right) {
    const merged = yjsUpdateReplicaCodec.merge(left, right),
      before = document(left);
    let candidate: Y.Doc | undefined;
    try {
      candidate = document(merged);
      readNodeDocument(candidate);
      assertStableDocumentIdentity(candidate, before);
      return merged;
    } finally {
      candidate?.destroy();
      before.destroy();
    }
  },
  normalizeSql(values) {
    return nodeDocumentReplicaCodec.toSql({ kind: "values", values });
  },
};

export const nodeDocumentReferenceReplicaCodec: ReplicaValueCodec = {
  ...nodeDocumentReplicaCodec,
  references(value) {
    const doc = document(value);
    try {
      return collectNodeDocumentEntityReferences(doc).map(reference => ({
        // 历史或库外别名允许不可用，源库已知别名的事件水位仍由捕获器保留。
        required: false,
        target: {
          table: "entity_identities",
          birth: "keyed",
          key: canonicalJson([
            ["entity_id", { kind: "values", values: [sqlValue(reference.entityId)] }],
            ["entity_kind", { kind: "values", values: [sqlValue(reference.kind)] }],
          ]),
        },
      }));
    } finally {
      doc.destroy();
    }
  },
};

export const nodeDocumentResourceReplicaCodec: ReplicaValueCodec = {
  ...nodeDocumentReferenceReplicaCodec,
  references(value) {
    const doc = document(value);
    try {
      return [
        ...(nodeDocumentReferenceReplicaCodec.references?.(value) ?? []),
        ...collectNodeDocumentResources(doc).flatMap(reference =>
          reference.startsWith(RESOURCE_REFERENCE_PREFIX)
            ? [
                {
                  required: true,
                  target: {
                    table: "resource_blobs",
                    birth: "keyed",
                    key: canonicalJson([
                      [
                        "id",
                        { kind: "values", values: [sqlValue(resourceReferenceId(reference))] },
                      ],
                    ]),
                  },
                },
              ]
            : []
        ),
      ];
    } finally {
      doc.destroy();
    }
  },
};

interface CounterState {
  base: string;
  p: Record<string, string>;
  n: Record<string, string>;
}

function records(values: readonly SqlValue[]): Record<string, unknown>[] {
  const input: unknown = JSON.parse(sqlText(values));
  if (!Array.isArray(input)) throw new Error("记录列表要求 JSON 数组");
  const seen = new Set<string>();
  return input.map(value => {
    const row = readObject(value);
    if (typeof row.id !== "string" || !row.id || seen.has(row.id))
      throw new Error("记录列表要求不重复的稳定 id");
    seen.add(row.id);
    return row;
  });
}
function recordTypes(doc: Y.Doc) {
  if ([...doc.share.keys()].some(key => key !== "records" && key !== "order"))
    throw new Error("记录列表共享结构无效");
  const items = doc.getMap<Y.Map<unknown>>("records"),
    order = doc.getArray<string>("order");
  for (const item of items.values())
    if (!(item instanceof Y.Map) || item.has("id")) throw new Error("记录共享类型无效");
  for (const id of order.toArray()) if (typeof id !== "string") throw new Error("记录顺序标识无效");
  return { items, order };
}
export const recordListReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous) {
    const rows = records(values),
      doc = document(previous);
    try {
      const before = Y.encodeStateVector(doc),
        { items, order } = recordTypes(doc);
      const wanted = rows.map(row => String(row.id)),
        keys = new Set(wanted);
      doc.transact(() => {
        for (const key of items.keys()) if (!keys.has(key)) items.delete(key);
        for (const row of rows) {
          const id = String(row.id);
          let item = items.get(id);
          if (!item) {
            item = new Y.Map<unknown>();
            items.set(id, item);
          }
          for (const key of item.keys()) if (!Object.hasOwn(row, key)) item.delete(key);
          for (const [key, value] of Object.entries(row))
            if (
              key !== "id" &&
              (!item.has(key) || canonicalJson(item.get(key)) !== canonicalJson(value))
            )
              item.set(key, value);
        }
        const original = order.toArray(),
          last = new Map(original.map((id, index) => [id, index]));
        for (let index = original.length - 1; index >= 0; index--) {
          const id = original[index];
          if (!id || !keys.has(id) || last.get(id) !== index) order.delete(index, 1);
        }
        const current = order.toArray();
        for (let index = 0; index < wanted.length; index++) {
          const id = wanted[index];
          if (!id || current[index] === id) continue;
          const existing = current.indexOf(id, index + 1);
          if (existing >= 0) {
            order.delete(existing, 1);
            current.splice(existing, 1);
          }
          order.insert(index, [id]);
          current.splice(index, 0, id);
        }
      });
      return encoded(doc, before);
    } finally {
      doc.destroy();
    }
  },
  toSql(value) {
    const doc = document(value);
    try {
      const { items, order } = recordTypes(doc),
        seen = new Set<string>(),
        rows: Record<string, unknown>[] = [];
      for (const id of order.toArray().reverse()) {
        if (seen.has(id)) continue;
        seen.add(id);
        const item = items.get(id);
        if (!item) continue;
        const row = Object.assign(Object.create(null) as Record<string, unknown>, item.toJSON(), {
          id,
        });
        rows.push(row);
      }
      rows.reverse();
      return [{ kind: "text", value: canonicalJson(rows) }];
    } finally {
      doc.destroy();
    }
  },
  merge: yjsTextReplicaCodec.merge,
  normalizeSql(values) {
    return [{ kind: "text", value: canonicalJson(records(values)) }];
  },
};
function unsigned(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,39})$/.test(value))
    throw new Error("计数分量无效");
  return value;
}
function component(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(readObject(value)).map(([actor, value]) => [actor, unsigned(value)])
  );
}
function counter(value: FieldValue): CounterState {
  const raw = readObject(JSON.parse(wireText(value)));
  if (typeof raw.base !== "string" || !/^-?(0|[1-9][0-9]{0,18})$/.test(raw.base))
    throw new Error("计数起点无效");
  return { base: raw.base, p: component(raw.p), n: component(raw.n) };
}
const total = (value: CounterState) =>
  BigInt(value.base) +
  Object.values(value.p).reduce((sum, value) => sum + BigInt(value), 0n) -
  Object.values(value.n).reduce((sum, value) => sum + BigInt(value), 0n);
const maximum = (left: Record<string, string>, right: Record<string, string>) =>
  Object.fromEntries(
    [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .sort()
      .map(actor => [
        actor,
        BigInt(left[actor] ?? "0") > BigInt(right[actor] ?? "0")
          ? (left[actor] ?? "0")
          : (right[actor] ?? "0"),
      ])
  );
export const counterReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous, context) {
    const value = values[0];
    if (values.length !== 1 || value?.kind !== "integer") throw new Error("计数列要求整数");
    if (!previous) return textValue({ base: value.value, p: {}, n: {} });
    const state = counter(previous),
      delta = BigInt(value.value) - total(state),
      side = delta >= 0n ? state.p : state.n;
    side[context.actor] = String(
      BigInt(side[context.actor] ?? "0") + (delta >= 0n ? delta : -delta)
    );
    return textValue(state);
  },
  toSql(value) {
    return [sqlValue(total(counter(value)))];
  },
  merge(left, right) {
    const a = counter(left),
      b = counter(right);
    if (a.base !== b.base) throw new Error("计数起点不同");
    return textValue({ base: a.base, p: maximum(a.p, b.p), n: maximum(a.n, b.n) });
  },
};

const zeroCounterReplicaCodec: ReplicaValueCodec = {
  ...counterReplicaCodec,
  fromSql(values, previous, context) {
    return counterReplicaCodec.fromSql(
      values,
      previous ?? (context.clock === "0" ? undefined : textValue({ base: "0", p: {}, n: {} })),
      context
    );
  },
};
const maxIntegerReplicaCodec: ReplicaValueCodec = {
  fromSql(values) {
    if (values.length !== 1 || values[0]?.kind !== "integer")
      throw new Error("最大整数类型要求SQLite整数");
    return { kind: "values", values };
  },
  toSql(value) {
    const item = one(value);
    if (item.kind !== "integer") throw new Error("最大整数载荷无效");
    return [item];
  },
  merge(left, right) {
    const a = one(left),
      b = one(right);
    if (a.kind !== "integer" || b.kind !== "integer") throw new Error("最大整数载荷无效");
    return BigInt(a.value) >= BigInt(b.value) ? left : right;
  },
};

interface SetState {
  adds: Record<string, { value: unknown; dots: string[] }>;
  removed: string[];
}
function members(text: string): Map<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value)) throw new Error("集合列要求 JSON 数组");
  return new Map(value.map(value => [canonicalJson(value), value]));
}
function setState(value: FieldValue): SetState {
  const raw = readObject(JSON.parse(wireText(value)));
  if (!Array.isArray(raw.removed) || !raw.removed.every(value => typeof value === "string"))
    throw new Error("集合删除记录无效");
  const adds = Object.fromEntries(
    Object.entries(readObject(raw.adds)).map(([key, input]) => {
      const value = readObject(input);
      if (
        canonicalJson(value.value) !== key ||
        !Array.isArray(value.dots) ||
        !value.dots.every(dot => typeof dot === "string")
      )
        throw new Error("集合添加记录无效");
      return [key, { value: value.value, dots: [...new Set(value.dots as string[])].sort() }];
    })
  );
  return { adds, removed: [...new Set(raw.removed as string[])].sort() };
}
function visibleSet(state: SetState): Map<string, unknown> {
  const removed = new Set(state.removed);
  return new Map(
    Object.entries(state.adds)
      .filter(([, value]) => value.dots.some(dot => !removed.has(dot)))
      .map(([key, value]) => [key, value.value])
  );
}
export const setReplicaCodec: ReplicaValueCodec = {
  fromSql(values, previous, context) {
    const next = members(sqlText(values)),
      state: SetState = previous ? setState(previous) : { adds: {}, removed: [] },
      before = visibleSet(state),
      removed = new Set(state.removed);
    let index = 0;
    for (const key of [...next.keys()].sort())
      if (!before.has(key)) {
        const old = state.adds[key];
        state.adds[key] = {
          value: next.get(key),
          dots: [...new Set([...(old?.dots ?? []), `${context.event}:${index++}`])].sort(),
        };
      }
    for (const [key, entry] of Object.entries(state.adds))
      if (!next.has(key)) for (const dot of entry.dots) removed.add(dot);
    state.removed = [...removed].sort();
    return textValue(state);
  },
  toSql(value) {
    const visible = visibleSet(setState(value));
    return [
      {
        kind: "text",
        value: canonicalJson([...visible.keys()].sort().map(key => visible.get(key))),
      },
    ];
  },
  merge(left, right) {
    const a = setState(left),
      b = setState(right);
    const adds = Object.fromEntries(
      [...new Set([...Object.keys(a.adds), ...Object.keys(b.adds)])].sort().map(key => [
        key,
        {
          value: a.adds[key]?.value ?? b.adds[key]?.value,
          dots: [...new Set([...(a.adds[key]?.dots ?? []), ...(b.adds[key]?.dots ?? [])])].sort(),
        },
      ])
    );
    return textValue({ adds, removed: [...new Set([...a.removed, ...b.removed])].sort() });
  },
  normalizeSql(values) {
    const items = members(sqlText(values));
    return [
      { kind: "text", value: canonicalJson([...items.keys()].sort().map(key => items.get(key))) },
    ];
  },
};

export const standardReplicaCodecs: ReplicaCodecs = {
  "history-payload@1": historyPayloadReplicaCodec,
  "history-resources@1": {
    ...immutableJsonValueReplicaCodec(validateHistoryResourceSet),
    rowValidation: createHistoryResourceAdmission().historyResourceRowValidation,
  },
  "data-table@1": tableReplicaCodec,
  "operation-subject@1": jsonValueReplicaCodec(validateOperationSubject),
  "operation-subject@2": immutableJsonValueReplicaCodec(validateOperationSubject),
  "pomodoro-plan@1": jsonValueReplicaCodec(value => {
    readPomodoroCalendarPlan(value, id => {
      if (
        (typeof id === "string" && /^[1-9][0-9]*$/.test(id)) ||
        (typeof id === "number" && Number.isSafeInteger(id) && id > 0)
      )
        return String(id);
      const marker = readObject(id),
        ref = readReference(marker.$tauRef);
      if (
        ref.table !== "calendar_event_records" ||
        !["string", "number"].includes(String(marker.$type)) ||
        Object.keys(marker).length !== 2
      )
        throw new Error("番茄钟显示计划的日程引用无效");
      return ref;
    });
  }),
  "json-value@1": jsonValueReplicaCodec(),
  "json-object@1": jsonObjectReplicaCodec(),
  "task-occurrence@1": occurrenceStateReplicaCodec,
  "task-occurrence@2": occurrenceRecordReplicaCodec,
  "yjs-text@2": yjsTextReplicaCodec,
  "yjs-update@2": yjsUpdateReplicaCodec,
  "node-document@1": nodeDocumentReplicaCodec,
  "node-document@2": nodeDocumentReferenceReplicaCodec,
  "node-document@3": nodeDocumentResourceReplicaCodec,
  "record-list@1": recordListReplicaCodec,
  "counter@1": counterReplicaCodec,
  "counter-zero@1": zeroCounterReplicaCodec,
  "max-integer@1": maxIntegerReplicaCodec,
  "set@1": setReplicaCodec,
};
