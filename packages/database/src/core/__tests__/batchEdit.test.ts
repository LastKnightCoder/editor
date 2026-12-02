import { describe, expect, it } from "vitest";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";
import { editableColumnsOf, planBatchEdit, supportsMultiValueBatchMode } from "../batchEdit";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as unknown as CellPlugin<unknown>[]);

const columns: ColumnDef[] = [
  { id: "title", title: "书名", type: "text", isPrimary: true },
  {
    id: "tags",
    title: "标签",
    type: "multiSelect",
    config: {
      options: [
        { id: "t1", name: "文学", color: "green" },
        { id: "t2", name: "科幻", color: "blue" },
        { id: "t3", name: "精读", color: "orange" },
      ],
    },
  },
  { id: "relMany", title: "作者", type: "relation", config: { targetTableId: 2, limit: "many" } },
  { id: "relOne", title: "系列", type: "relation", config: { targetTableId: 3, limit: "one" } },
  { id: "calc", title: "公式", type: "formula", config: { formula: "" } },
  { id: "ro", title: "只读", type: "text", readonly: true },
];

const rows: RowData[] = [
  { id: "r1", title: "一", tags: ["t1"], relMany: ["a1"], relOne: ["s1"] },
  { id: "r2", title: "二", tags: ["t1", "t2"], relMany: ["a1", "a2"], relOne: null },
  { id: "r3", title: "三", tags: null, relMany: null, relOne: null },
];

describe("batchEdit core", () => {
  it("批量设值经过字段保存归一化，评分与进度不绕过字段约束", () => {
    const star: ColumnDef = {
      id: "star",
      title: "评分",
      type: "star",
      config: { max: 2, step: 0.5 },
    };
    const progress: ColumnDef = { id: "p", title: "进度", type: "progress" };
    expect(
      planBatchEdit({ rows, plugins }, ["r1"], star, { kind: "set", value: 3 }).patches[0].value
    ).toBe(2);
    expect(
      planBatchEdit({ rows, plugins }, ["r1"], progress, {
        kind: "set",
        value: { current: -1, target: 0.5 },
      }).patches[0].value
    ).toEqual({ current: 0, target: 0.5 });
    expect(
      planBatchEdit({ rows, plugins }, ["r1"], progress, { kind: "clear" }).patches[0].value
    ).toBeNull();
  });
  it("过滤公式、只读与缺失插件列，仅保留可编辑列", () => {
    const withUnknown: ColumnDef[] = [...columns, { id: "u", title: "未知", type: "unknown-x" }];
    expect(editableColumnsOf(withUnknown, plugins).map(c => c.id)).toEqual([
      "title",
      "tags",
      "relMany",
      "relOne",
    ]);
  });

  it("仅多选列与多行关联列开放追加/移除模式，单行关联列不支持追加", () => {
    expect(supportsMultiValueBatchMode(columns[1])).toBe(true);
    expect(supportsMultiValueBatchMode(columns[2])).toBe(true);
    expect(supportsMultiValueBatchMode(columns[3])).toBe(false);
    expect(supportsMultiValueBatchMode(columns[0])).toBe(false);
  });

  it("多选列追加去重、移除与替换各按语义生成补丁", () => {
    const appended = planBatchEdit({ rows, plugins }, ["r1", "r2", "r3"], columns[1], {
      kind: "append",
      ids: ["t1", "t3"],
    });
    expect(appended.patches).toEqual([
      { rowId: "r1", columnId: "tags", value: ["t1", "t3"] },
      { rowId: "r2", columnId: "tags", value: ["t1", "t2", "t3"] },
      { rowId: "r3", columnId: "tags", value: ["t1", "t3"] },
    ]);

    const removed = planBatchEdit({ rows, plugins }, ["r1", "r2"], columns[1], {
      kind: "remove",
      ids: ["t1"],
    });
    expect(removed.patches).toEqual([
      { rowId: "r1", columnId: "tags", value: [] },
      { rowId: "r2", columnId: "tags", value: ["t2"] },
    ]);

    const cleared = planBatchEdit({ rows, plugins }, ["r1", "r2"], columns[1], { kind: "clear" });
    expect(cleared.patches).toEqual([
      { rowId: "r1", columnId: "tags", value: null },
      { rowId: "r2", columnId: "tags", value: null },
    ]);
  });

  it("单行关联列 set 截断为一个 id", () => {
    const plan = planBatchEdit({ rows, plugins }, ["r1", "r2"], columns[3], {
      kind: "set",
      value: ["s2", "s3"],
    });
    expect(plan.patches).toEqual([
      { rowId: "r1", columnId: "relOne", value: ["s2"] },
      { rowId: "r2", columnId: "relOne", value: ["s2"] },
    ]);
  });
});
