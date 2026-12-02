import { expect, it } from "vitest";
import {
  jsonObjectReplicaCodec,
  occurrenceStateReplicaCodec,
  occurrenceRecordReplicaCodec,
} from "./replica-json-object";
import {
  canonicalJson,
  type FieldValue,
  type ReplicaValueCodec,
  type SqlValue,
} from "@tau/db-schema/replication";

const sql = (value: unknown): readonly SqlValue[] => [
  { kind: "text", value: JSON.stringify(value) },
];
const version = (actor: string, clock: number) => ({
  actor,
  event: `${actor}#${clock}`,
  sequence: String(clock),
  clock: String(clock),
});
it("完成记录的状态与创建时间共同竞争，改期独立，旧两字段编码不冒充新组", () => {
  const codec = occurrenceRecordReplicaCodec;
  const base = codec.fromSql(
    sql({ completedAt: null, skipped: false }),
    undefined,
    version("seed", 0)
  );
  const a = codec.fromSql(
    sql({ completedAt: 10, skipped: false, completionCreatedAt: 11 }),
    base,
    version("a", 1)
  );
  const b = codec.fromSql(
    sql({ completedAt: null, skipped: true, completionCreatedAt: 22 }),
    base,
    version("z", 1)
  );
  const schedule = codec.fromSql(
    sql({ completedAt: null, skipped: false, scheduledAt: "2026-02-05" }),
    base,
    version("schedule", 1)
  );
  const merged = codec.merge(codec.merge(codec.merge(base, a), b), schedule);
  expect(visible(codec, merged)).toEqual({
    completedAt: null,
    skipped: true,
    completionCreatedAt: 22,
    scheduledAt: "2026-02-05",
  });
  expect(codec.merge(schedule, codec.merge(b, codec.merge(a, base)))).toEqual(merged);
  expect(codec.merge(merged, merged)).toEqual(merged);
  const old = occurrenceStateReplicaCodec.fromSql(
    sql({ completedAt: 10, skipped: false }),
    undefined,
    version("old", 1)
  );
  expect(() => codec.toSql(old)).toThrow("属性组无效");
  expect(() =>
    codec.fromSql(
      sql({ completedAt: 10, skipped: false, completionCreatedAt: "invalid" }),
      undefined,
      version("new", 1)
    )
  ).toThrow("创建时间无效");
});
function visible(codec: ReplicaValueCodec, value: FieldValue): unknown {
  const text = codec.toSql(value)[0];
  if (text?.kind !== "text") throw new Error("对象投影缺失");
  return JSON.parse(text.value);
}
it("独立属性合并可交换、可结合且幂等，完整状态能还原并保留未知属性", () => {
  const codec = jsonObjectReplicaCodec(),
    base = codec.fromSql(
      sql({ left: 0, right: 0, extra: { value: "preserved" } }),
      undefined,
      version("seed", 0)
    );
  const left = codec.fromSql(
    sql({ left: 1, right: 0, extra: { value: "preserved" } }),
    base,
    version("a", 1)
  );
  const right = codec.fromSql(
    sql({ left: 0, right: 2, extra: { value: "preserved" } }),
    base,
    version("z", 1)
  );
  const a = codec.merge(codec.merge(base, left), right),
    b = codec.merge(right, codec.merge(left, base));
  expect(visible(codec, a)).toEqual({ left: 1, right: 2, extra: { value: "preserved" } });
  expect(canonicalJson(a)).toBe(canonicalJson(b));
  expect(codec.merge(a, a)).toEqual(a);
});

it("大对象只改一个属性时不重复发送未改变的载荷，合入原状态后可准确还原", () => {
  const codec = jsonObjectReplicaCodec(),
    large = "原始资料".repeat(4096),
    base = codec.fromSql(sql({ value: 1, retained: large }), undefined, version("seed", 0));
  const delta = codec.fromSql(sql({ value: 2, retained: large }), base, version("a", 1));
  expect(canonicalJson(delta).length).toBeLessThan(large.length);
  expect(visible(codec, codec.merge(base, delta))).toEqual({ value: 2, retained: large });
});
it("属性删除留下版本，另一端未修改的旧值不会使其复活，后来明确添加可以恢复", () => {
  const codec = jsonObjectReplicaCodec(),
    base = codec.fromSql(sql({ removed: "old", kept: 1 }), undefined, version("seed", 0));
  const deletion = codec.fromSql(sql({ kept: 1 }), base, version("a", 1)),
    change = codec.fromSql(sql({ removed: "old", kept: 2 }), base, version("z", 1));
  const merged = codec.merge(codec.merge(base, deletion), change);
  expect(visible(codec, merged)).toEqual({ kept: 2 });
  const recreate = codec.fromSql(sql({ removed: "new", kept: 2 }), merged, version("z", 2));
  expect(visible(codec, codec.merge(merged, recreate))).toEqual({ removed: "new", kept: 2 });
});
it("完成与跳过保持同一原子状态，改期独立合并，非法组合拒绝", () => {
  const codec = occurrenceStateReplicaCodec,
    base = codec.fromSql(sql({ completedAt: null, skipped: false }), undefined, version("seed", 0));
  const completed = codec.fromSql(sql({ completedAt: 10, skipped: false }), base, version("a", 1)),
    skipped = codec.fromSql(sql({ completedAt: null, skipped: true }), base, version("z", 1)),
    schedule = codec.fromSql(
      sql({ completedAt: null, skipped: false, scheduledAt: "2026-10-02" }),
      base,
      version("other", 1)
    );
  expect(
    visible(codec, codec.merge(codec.merge(codec.merge(base, completed), skipped), schedule))
  ).toEqual({ completedAt: null, skipped: true, scheduledAt: "2026-10-02" });
  expect(() =>
    codec.fromSql(sql({ completedAt: 10, skipped: true }), base, version("a", 2))
  ).toThrow("周期发生状态无效");
});
it("相同属性版本的矛盾值和绕过原子组的编码均拒绝，不按合并顺序挑选", () => {
  const codec = jsonObjectReplicaCodec(),
    a = codec.fromSql(sql({ value: 1 }), undefined, version("a", 1)),
    b = codec.fromSql(sql({ value: 2 }), undefined, version("a", 1));
  expect(() => codec.merge(a, b)).toThrow("矛盾值");
  expect(() => codec.merge(b, a)).toThrow("矛盾值");
  const field: FieldValue = {
    kind: "values",
    values: sql({
      version: 1,
      atoms: {
        [canonicalJson(["completedAt"])]: {
          stamp: { actor: "a", clock: "1", sequence: "1" },
          value: { completedAt: 10 },
        },
      },
    }),
  };
  expect(() => occurrenceStateReplicaCodec.toSql(field)).toThrow("属性组无效");
});

it("JSON 内不安全整数拒绝准入，不允许解析舍入后冒充原值", () => {
  const codec = jsonObjectReplicaCodec(),
    raw: readonly SqlValue[] = [{ kind: "text", value: '{"nested":{"unsafe":9007199254740993}}' }];
  expect(() => codec.fromSql(raw, undefined, version("a", 1))).toThrow("安全范围");
  expect(() => codec.normalizeSql?.(raw)).toThrow("安全范围");
});
