import { expect, it } from "vitest";
import { canonicalJson, type FieldValue, type SqlValue } from "@tau/db-schema/replication";
import { jsonValueReplicaCodec, immutableJsonValueReplicaCodec } from "./replica-json-value";

const version = (actor: string, clock: number) => ({
  actor,
  event: `${actor}#${clock}`,
  clock: String(clock),
  sequence: String(clock),
});
const sql = (value: unknown): readonly SqlValue[] => [
  { kind: "text", value: JSON.stringify(value) },
];

it("不可变 JSON 的相同材料跨来源编码一致，矛盾材料和非法格式明确拒绝", () => {
  const codec = immutableJsonValueReplicaCodec(),
    a = codec.fromSql(sql({ target: "42", nested: [1, null] }), undefined, version("a", 1)),
    b = codec.fromSql(sql({ nested: [1, null], target: "42" }), undefined, version("b", 7));
  expect(a).toEqual(b);
  expect(codec.merge(a, b)).toEqual(a);
  expect(codec.merge(b, a)).toEqual(a);
  expect(codec.toSql(a)).toEqual([
    { kind: "text", value: canonicalJson({ target: "42", nested: [1, null] }) },
  ]);
  const other = codec.fromSql(sql({ target: "43" }), undefined, version("a", 2));
  expect(() => codec.merge(a, other)).toThrow("矛盾");
  expect(() =>
    codec.fromSql([{ kind: "text", value: '{"n":9007199254740993}' }], undefined, version("a", 1))
  ).toThrow("安全范围");
});

it("完整 JSON 值与 SQL 空值能往返，整体合并可交换、结合且幂等", () => {
  const codec = jsonValueReplicaCodec(),
    a = codec.fromSql(sql({ type: "daily", interval: 1 }), undefined, version("a", 1)),
    b = codec.fromSql(sql({ type: "weekly", interval: 2 }), a, version("z", 1)),
    stop = codec.fromSql([{ kind: "null" }], a, version("a", 2));
  for (const value of [null, [], "value", { nested: { kept: true } }]) {
    const encoded = codec.fromSql(sql(value), undefined, version("seed", 0));
    const result = codec.toSql(encoded)[0];
    expect(result?.kind === "text" && JSON.parse(result.value)).toEqual(value);
  }
  const merged = codec.merge(codec.merge(a, b), stop);
  expect(codec.toSql(merged)).toEqual([{ kind: "null" }]);
  expect(canonicalJson(merged)).toBe(canonicalJson(codec.merge(stop, codec.merge(b, a))));
  expect(codec.merge(merged, merged)).toEqual(merged);
  expect(codec.toSql(codec.merge(a, b))).toEqual(sql({ interval: 2, type: "weekly" }));
});

it("矛盾版本与非法 JSON 拒绝，结构校验也检查收到的原始载荷", () => {
  const codec = jsonValueReplicaCodec(value => {
    if (value !== null && (!value || typeof value !== "object" || Array.isArray(value)))
      throw new Error("rule-invalid");
  });
  const a = codec.fromSql(sql({ interval: 1 }), undefined, version("a", 1)),
    b = codec.fromSql(sql({ interval: 2 }), undefined, version("a", 1));
  expect(() => codec.merge(a, b)).toThrow("矛盾值");
  expect(() => codec.merge(b, a)).toThrow("矛盾值");
  expect(() => codec.fromSql(sql([]), undefined, version("a", 2))).toThrow("rule-invalid");
  const wrong = jsonValueReplicaCodec().fromSql(sql([]), undefined, version("z", 3));
  expect(() => codec.toSql(wrong)).toThrow("rule-invalid");
  expect(() => codec.merge(a, wrong)).toThrow("rule-invalid");
  const bad: FieldValue = {
    kind: "values",
    values: [
      {
        kind: "text",
        value: JSON.stringify({
          version: 1,
          stamp: { actor: "z", clock: "3", sequence: "3" },
          sql: { kind: "text", value: '{"id":9007199254740993}' },
        }),
      },
    ],
  };
  expect(() => codec.toSql(bad)).toThrow("安全范围");
});
