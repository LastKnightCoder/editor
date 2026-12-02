import { describe, expect, it } from "vitest";
import type { ColumnDef, RowData } from "../../../types";
import PluginManager from "../../../PluginManager";
import { validateNumberConfig } from "../ConfigPanel";

// 改成百分比会改用户数据（80 → 0.8），这里锁住只在该换算时换算、且整列一起换
const column = (config?: object): ColumnDef => ({
  id: "c",
  title: "完成度",
  type: "number",
  config,
});
const rows: RowData[] = [
  { id: "1", c: 80 },
  { id: "2", c: 0.5 },
  { id: "3", c: null },
  { id: "4", c: 100 },
];
const ctx = (col: ColumnDef | null, data = rows) => ({
  column: col,
  columns: col ? [col] : [],
  rows: data,
  pluginManager: new PluginManager(),
});

describe("validateNumberConfig", () => {
  it("数字列改成百分比且有大于 1 的值时，整列数值除以 100，空值不动", () => {
    const result = validateNumberConfig({ format: "percent" }, ctx(column()));
    expect(result).toEqual({
      ok: true,
      config: { format: "percent" },
      cellValues: [
        { rowId: "1", value: 0.8 },
        { rowId: "2", value: 0.005 },
        { rowId: "4", value: 1 },
      ],
    });
  });

  it("取消勾选换算时只改格式，草稿字段不进配置", () => {
    const result = validateNumberConfig(
      { format: "percent", rescalePercent: false },
      ctx(column())
    );
    expect(result).toEqual({ ok: true, config: { format: "percent" }, cellValues: undefined });
  });

  it("本来就是百分比、值都不大于 1、或是新建列时不换算", () => {
    const already = validateNumberConfig(
      { format: "percent", precision: 1 },
      ctx(column({ format: "percent" }))
    );
    const small = validateNumberConfig({ format: "percent" }, ctx(column(), [{ id: "1", c: 0.3 }]));
    const created = validateNumberConfig({ format: "percent" }, ctx(null));
    for (const result of [already, small, created])
      expect(result.ok && result.cellValues).toBeUndefined();
  });

  it("从文本改成数字百分比时不换算（原值还不是数字）", () => {
    const text: ColumnDef = { id: "c", title: "完成度", type: "text" };
    const result = validateNumberConfig({ format: "percent" }, ctx(text, [{ id: "1", c: "80" }]));
    expect(result.ok && result.cellValues).toBeUndefined();
  });
});
