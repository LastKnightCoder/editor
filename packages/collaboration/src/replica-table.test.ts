import { expect, it } from "vitest";
import { tableReplicaCodec as codec, tableReferenceReplicaCodec } from "./replica-table";
import {
  canonicalJson,
  sqlValue,
  encodeCodecSqlReferences,
  decodeCodecSqlReferences,
  type FieldValue,
  type ReplicationField,
} from "@tau/db-schema/replication";
import * as Y from "yjs";

const input = (columns: unknown[], rows: unknown[]) => [
  sqlValue(JSON.stringify(columns)),
  sqlValue(JSON.stringify(rows)),
];
const context = (actor: string, at = 1) => ({
  actor,
  event: `${actor}#${at}`,
  clock: String(at),
  sequence: String(at),
});
const columns = [
  { id: "name", title: "名称", type: "text" },
  { id: "count", title: "数量", type: "number", config: { precision: 2 } },
];
function visible(value: FieldValue) {
  return codec.toSql(value).map(value => {
    if (value.kind !== "text") throw new Error("missing table projection");
    return JSON.parse(value.value);
  });
}
const base = () =>
  codec.fromSql(input(columns, [{ id: "r", name: "原稿", count: 0 }]), undefined, context("seed"));

it("独立单元格、列名和顺序并发修改可以交换合并，重复到达不会重复行", () => {
  const initial = base(),
    left = codec.fromSql(
      input([{ ...columns[0], title: "改名" }, columns[1]], [{ id: "r", name: "左", count: 0 }]),
      initial,
      context("left")
    ),
    right = codec.fromSql(
      input([...columns].reverse(), [
        { id: "r", name: "原稿", count: 7 },
        { id: "new", name: "新", count: 8 },
      ]),
      initial,
      context("right")
    );
  const a = codec.merge(codec.merge(initial, left), right),
    b = codec.merge(right, codec.merge(left, initial));
  expect(visible(a)).toEqual([
    [columns[1], { ...columns[0], title: "改名" }],
    [
      { id: "r", name: "左", count: 7 },
      { id: "new", name: "新", count: 8 },
    ],
  ]);
  expect(canonicalJson(a)).toBe(canonicalJson(b));
  expect(codec.merge(a, a)).toEqual(a);
});

it("行删除压过未观察删除的旧编辑，观察删除后的明确恢复可以重新显示", () => {
  const initial = base(),
    deleted = codec.fromSql(input(columns, []), initial, context("delete")),
    edited = codec.fromSql(
      input(columns, [{ id: "r", name: "离线", count: 3 }]),
      initial,
      context("edit")
    ),
    combined = codec.merge(codec.merge(initial, deleted), edited);
  expect(visible(combined)[1]).toEqual([]);
  const restored = codec.fromSql(
    input(columns, [{ id: "r", name: "恢复", count: 3 }]),
    combined,
    context("restore", 2)
  );
  expect(visible(codec.merge(combined, restored))[1]).toEqual([
    { id: "r", name: "恢复", count: 3 },
  ]);
});

it("列删除不被旧单元格修改复活，换列类型不把旧类型输入解释成新类型", () => {
  const initial = base(),
    removed = codec.fromSql(
      input([columns[0]], [{ id: "r", name: "原稿" }]),
      initial,
      context("remove")
    ),
    oldCell = codec.fromSql(
      input(columns, [{ id: "r", name: "原稿", count: 99 }]),
      initial,
      context("cell")
    );
  expect(visible(codec.merge(codec.merge(initial, oldCell), removed))).toEqual([
    [columns[0]],
    [{ id: "r", name: "原稿" }],
  ]);
  const changed = codec.fromSql(
    input(
      [columns[0], { id: "count", title: "数量", type: "text" }],
      [{ id: "r", name: "原稿", count: "新类型" }]
    ),
    initial,
    context("type")
  );
  expect(visible(codec.merge(codec.merge(initial, changed), oldCell))[1]).toEqual([
    { id: "r", name: "原稿", count: "新类型" },
  ]);
});

it("未知插件值和未登记扩展属性无损往返，清空单元格与缺失值保持区别", () => {
  const custom = [
      ...columns,
      {
        id: "plugin",
        title: "扩展",
        type: "vendor.custom",
        config: { nested: [false, null, "文"] },
        vendor: { retained: true },
      },
    ],
    rows = [
      {
        id: "r",
        name: null,
        count: 0,
        plugin: { false: false, nested: ["", null, 2] },
        detailContentId: 42,
        extension: ["原件"],
      },
    ],
    initial = codec.fromSql(input(custom, rows), undefined, context("seed"));
  expect(visible(initial)).toEqual([custom, rows]);
  const cleared = codec.fromSql(
    input(custom, [{ ...rows[0], plugin: null }]),
    initial,
    context("clear")
  );
  const complete = codec.merge(initial, cleared);
  expect(visible(complete)[1]).toEqual([{ ...rows[0], plugin: null }]);
  const without = Object.fromEntries(Object.entries(rows[0]).filter(([key]) => key !== "plugin"));
  const missing = codec.fromSql(input(custom, [without]), complete, context("missing", 2));
  expect(visible(codec.merge(complete, missing))[1]).toEqual([without]);
});

it("大表单元格修改只传差量，删除信息在没有新增结构时仍可重放", () => {
  const rows = Array.from({ length: 256 }, (_, at) => ({
      id: `row-${at}`,
      name: "保留原件".repeat(64),
      count: at,
    })),
    initial = codec.fromSql(input(columns, rows), undefined, context("seed")),
    nextRows = rows.map((row, at) => (at === 12 ? { ...row, count: -1 } : row)),
    delta = codec.fromSql(input(columns, nextRows), initial, context("edit"));
  expect(canonicalJson(delta).length).toBeLessThan(canonicalJson(initial).length / 20);
  expect(visible(codec.merge(initial, delta))[1]).toEqual(nextRows);
  const full = codec.merge(initial, delta),
    removed = codec.fromSql(input(columns, nextRows.slice(1)), full, context("delete"));
  expect(visible(codec.merge(full, removed))[1]).toEqual(nextRows.slice(1));
});

it("重复身份、保留列名和不完整共享状态拒绝进入表格权威", () => {
  for (const value of [
    input([columns[0], columns[0]], []),
    input(columns, [{ id: "r" }, { id: "r" }]),
    input([{ id: "id", type: "text" }], []),
    input([{ id: "bad" }], []),
  ])
    expect(() => codec.fromSql(value, undefined, context("invalid"))).toThrow();
  const initial = base(),
    delta = codec.fromSql(
      input(columns, [{ id: "r", name: "新", count: 0 }]),
      initial,
      context("edit")
    );
  expect(() => codec.toSql(delta)).toThrow("前置");
});

it("外部 JSON 的原型同名属性按原键往返，不变成继承属性", () => {
  const rows = JSON.parse('[{"id":"r","name":"原稿","__proto__":{"kept":true}}]');
  const initial = codec.fromSql(input(columns, rows), undefined, context("source"));
  expect(canonicalJson(visible(initial)[1])).toBe(canonicalJson(rows));
});

it("两端首次创建相同稳定行列时保留不同单元格，不让记录容器互相替代", () => {
  const initial = base(),
    sharedColumns = [...columns, { id: "shared", title: "共用列", type: "text" }];
  const left = codec.fromSql(
    input(sharedColumns, [
      { id: "r", name: "原稿", count: 0, shared: "左值" },
      { id: "new", name: "新行" },
    ]),
    initial,
    context("left")
  );
  const right = codec.fromSql(
    input(sharedColumns, [
      { id: "r", name: "原稿", count: 0 },
      { id: "new", count: 7, shared: "右值" },
    ]),
    initial,
    context("right")
  );
  const merged = codec.merge(codec.merge(initial, left), right);
  expect(visible(merged)).toEqual([
    sharedColumns,
    [
      { id: "r", name: "原稿", count: 0, shared: "左值" },
      { id: "new", name: "新行", count: 7, shared: "右值" },
    ],
  ]);
  expect(visible(codec.merge(codec.merge(initial, right), left))).toEqual(visible(merged));
});

const referenceField: ReplicationField = {
  id: "table",
  columns: ["columns", "rows"],
  codec: "table",
  codecReferences: [{ targetTable: "contents", required: true }],
};
const referenceCodec = tableReferenceReplicaCodec({ "rich-text": [["value", "*", "contentId"]] });
const referenceColumns = [...columns, { id: "body", title: "正文", type: "rich-text" }];
const encodeReferences = (values: ReturnType<typeof input>) =>
  encodeCodecSqlReferences(referenceField, referenceCodec, values, id => ({
    table: "contents",
    key: `body-${id}`,
    birth: "life",
  }));

it("动态正文与行详情只在声明位置转为稳定身份，接收还原本机地址且普通数字保持原义", () => {
  const sql = input(referenceColumns, [
    {
      id: "r",
      count: 11,
      extension: { contentId: 11 },
      detailContentId: 11,
      body: [{ contentId: 22, title: "原题" }],
    },
  ]);
  const encoded = referenceCodec.fromSql(encodeReferences(sql), undefined, context("source"));
  expect(referenceCodec.references?.(encoded).map(reference => reference.target.key)).toEqual([
    "body-11",
    "body-22",
  ]);
  const restored = decodeCodecSqlReferences(
    referenceField,
    referenceCodec,
    referenceCodec.toSql(encoded),
    ref => sqlValue(ref.key === "body-11" ? 91n : 92n)
  );
  const row = restored[1];
  if (row?.kind !== "text") throw new Error("missing rows");
  expect(JSON.parse(row.value)).toEqual([
    {
      id: "r",
      count: 11,
      extension: { contentId: 11 },
      detailContentId: 91,
      body: [{ contentId: 92, title: "原题" }],
    },
  ]);
  expect(() => referenceCodec.fromSql(sql, undefined, context("bad"))).toThrow();
});

it("替换、清空与删除行仍保留可恢复正文的耐久依赖，传入更新不能物理移除持有", () => {
  const first = referenceCodec.fromSql(
    encodeReferences(input(referenceColumns, [{ id: "r", body: [{ contentId: 11 }] }])),
    undefined,
    context("source")
  );
  const delta = referenceCodec.fromSql(
    encodeReferences(input(referenceColumns, [{ id: "r", body: [{ contentId: 22 }] }])),
    first,
    context("source", 2)
  );
  const replaced = referenceCodec.merge(first, delta),
    deleted = referenceCodec.fromSql(
      encodeReferences(input(referenceColumns, [])),
      replaced,
      context("source", 3)
    ),
    full = referenceCodec.merge(replaced, deleted);
  expect(referenceCodec.references?.(full).map(reference => reference.target.key)).toEqual([
    "body-11",
    "body-22",
  ]);
  const doc = new Y.Doc({ gc: false });
  try {
    if (full.kind !== "values" || full.values[0]?.kind !== "blob")
      throw new Error("missing shared state");
    Y.applyUpdate(
      doc,
      Uint8Array.from(full.values[0].value.match(/../g) ?? [], pair => Number.parseInt(pair, 16))
    );
    const vector = Y.encodeStateVector(doc);
    doc.getMap("references").clear();
    for (const id of doc.getMap("rows").keys())
      doc.getMap(canonicalJson(["rows", id, "cells"])).clear();
    const forged: FieldValue = {
      kind: "values",
      values: [sqlValue(Y.encodeStateAsUpdate(doc, vector)), sqlValue(null)],
    };
    expect(() => referenceCodec.merge(full, forged)).toThrow("物理移除");
  } finally {
    doc.destroy();
  }
});

it("动态引用不能跨出声明列或目标，缺失字段 model 和不可表示的列路径明确拒绝", () => {
  const sql = input(referenceColumns, [{ id: "r", body: [{ contentId: 11 }] }]);
  for (const column of [-1, 2, 1.5])
    expect(() =>
      encodeCodecSqlReferences(
        referenceField,
        {
          ...referenceCodec,
          sqlReferences: () => [{ column, definitions: [{ path: [], targetTable: "contents" }] }],
        },
        sql,
        () => ({ table: "contents", key: "body", birth: "life" })
      )
    ).toThrow("引用列");
  expect(() =>
    encodeCodecSqlReferences(
      { ...referenceField, codecReferences: undefined },
      referenceCodec,
      sql,
      () => ({ table: "contents", key: "body", birth: "life" })
    )
  ).toThrow("引用列");
  const supported = tableReferenceReplicaCodec({ "rich-text": [["value", "*", "contentId"]] }, [
    "text",
    "number",
    "rich-text",
  ]);
  expect(() => supported.sqlReferences?.(input([{ id: "p", type: "vendor.unknown" }], []))).toThrow(
    "尚未接管"
  );
  expect(() => supported.sqlReferences?.(input([{ id: "*", type: "rich-text" }], []))).toThrow(
    "通配"
  );
});
