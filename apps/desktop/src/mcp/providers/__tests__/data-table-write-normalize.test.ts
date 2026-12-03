import { describe, expect, it } from "vitest";
import { builtInFieldModels, tableToMarkdown, type ColumnDef } from "@tau/database/model";
import {
  buildAddedColumns,
  buildCreateTableData,
  buildRowUpserts,
  normalizeCellInput,
} from "../data-table-write-normalize";

const title: ColumnDef = { id: "title", title: "名称", type: "text", isPrimary: true };
const normalize = (column: ColumnDef, raw: unknown) =>
  normalizeCellInput(column, raw, {
    mutatedColumns: new Map(),
    createdOptions: [],
  });

describe("数据表可读值写入边界", () => {
  it("重复更新同一行时拒绝整批，避免后一个整行覆盖前一个修改", () => {
    const table = { columns: [title], rows: [{ id: "r", title: "原值" }] };
    expect(() =>
      buildRowUpserts(table, [
        { rowId: "r", cells: { 名称: "第一次" } },
        { rowId: "r", cells: { 名称: "第二次" } },
      ])
    ).toThrow("rowId=r");
    expect(table.rows).toEqual([{ id: "r", title: "原值" }]);
  });

  it("只提交触及字段，并为原先缺失的字段提供明确空值基线", () => {
    const amount = { id: "amount", title: "数量", type: "number" };
    const result = buildRowUpserts(
      { columns: [title, amount], rows: [{ id: "r", title: "保留" }] },
      [{ rowId: "r", cells: { 数量: 2 } }]
    );
    expect(result.upsert).toEqual([{ id: "r", amount: 2 }]);
    expect(result.expected).toEqual([{ id: "r", amount: null }]);
    expect(result.summaries[0].title).toBe("保留");
  });

  it("缺省选项配置时，同批新增行仍复用同名选项身份", () => {
    const column = { id: "status", title: "状态", type: "select" };
    const result = buildRowUpserts({ columns: [title, column], rows: [] }, [
      { cells: { 名称: "甲", 状态: "新选项" } },
      { cells: { 名称: "乙", 状态: "新选项" } },
    ]);
    const options = result.nextColumns?.find(col => col.id === "status")?.config as {
      options: Array<{ id: string; name: string }>;
    };
    expect(options.options.map(option => option.name)).toEqual(["新选项"]);
    expect(result.upsert.map(row => row.status)).toEqual([
      options.options[0].id,
      options.options[0].id,
    ]);
  });

  it.each([
    "2026-02-31",
    "2026-02-31T12:00:00Z",
    "2026-12-03 23:60",
    "2026-12-03T12:00:60Z",
    Infinity,
  ])("非法日期 %s 不会被自动进位或作为无效时间戳落库", raw => {
    expect(() =>
      normalize({ id: "d", title: "日期", type: "date", config: { showTime: true } }, raw)
    ).toThrow();
  });

  it("保留合法时间、开放区间，并拒绝把区间静默截成单日期", () => {
    const date = { id: "d", title: "日期", type: "date", config: { showTime: true } };
    expect(normalize(date, "2026-12-03 15:30")).toEqual({
      start: new Date(2026, 11, 3, 15, 30).getTime(),
      end: null,
    });
    expect(normalize(date, "2026-12-03T15:30:00+08:00")).toEqual({
      start: Date.UTC(2026, 11, 3, 7, 30),
      end: null,
    });
    expect(normalize(date, "2026-12-03T15:30:00.123456Z")).toEqual({
      start: Date.UTC(2026, 11, 3, 15, 30, 0, 123),
      end: null,
    });
    expect(() => normalize(date, ["2026-12-03", "2026-12-04"])).toThrow();
    const range = { ...date, config: { isRange: true } };
    expect(normalize(range, "2026-12-03")).toEqual({
      start: new Date(2026, 11, 3).getTime(),
      end: null,
    });
    expect(normalize(range, ["2026-12-04", "2026-12-03"])).toEqual({
      start: new Date(2026, 11, 3).getTime(),
      end: new Date(2026, 11, 4).getTime(),
    });
  });

  it("进度统一存为数值对象，与字段模型导出保持一致", () => {
    const column = { id: "p", title: "进度", type: "progress" };
    const value = normalize(column, 1);
    expect(value).toEqual({ current: 1, target: 100 });
    expect(normalize(column, { current: 3, target: 10 })).toEqual({ current: 3, target: 10 });
    const output = tableToMarkdown({
      columns: [column],
      rows: [{ id: "r", p: value }],
      models: builtInFieldModels,
    });
    expect(output.markdown).toContain("1%");
    for (const raw of [
      { current: "3", target: 10 },
      { current: 3, target: 0 },
      { current: -1, target: 10 },
      NaN,
    ]) {
      expect(() => normalize(column, raw)).toThrow();
    }
  });

  it("关联标题必须唯一，显式行 ID 仍可定位同名目标", () => {
    const column = { id: "rel", title: "关联", type: "relation", config: { targetTableId: 1 } };
    const options = {
      mutatedColumns: new Map(),
      createdOptions: [],
      relationTargets: new Map([
        [
          "rel",
          new Map([
            ["a", "同名"],
            ["b", "同名"],
          ]),
        ],
      ]),
    };
    expect(() => normalizeCellInput(column, "同名", options)).toThrow("行 ID");
    expect(normalizeCellInput(column, ["b"], options)).toEqual(["b"]);
  });

  it("同批公式可以引用前一列，且空表达式与不存在的字段不能保存", () => {
    const result = buildAddedColumns(
      [title],
      [
        { title: "一", type: "formula", formula: "1" },
        { title: "二", type: "formula", formula: "[一] + 1" },
      ],
      builtInFieldModels
    );
    expect(result.added[1].config).toMatchObject({ output: "number" });
    for (const formula of ["", "[不存在] + 1"]) {
      expect(() =>
        buildAddedColumns(
          [title],
          [{ title: "坏公式", type: "formula", formula }],
          builtInFieldModels
        )
      ).toThrow();
    }
    expect(() =>
      buildCreateTableData([{ title: "日期", type: "date" }], [{ 日期: "2026-02-31" }])
    ).toThrow();
  });
});
