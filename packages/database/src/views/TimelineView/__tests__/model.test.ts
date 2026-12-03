import { assert, describe, expect, it } from "vitest";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../../types";
import {
  addLocalDays,
  buildMonthBands,
  buildTimelineDateUpdates,
  computeDraggedDays,
  canDragSpan,
  resolveTimelineSpan,
  startOfLocalDay,
} from "../model";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);

const day = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h, 0, 0, 0).getTime();

describe("Timeline 模型计算", () => {
  const rangeCol: ColumnDef = {
    id: "span",
    title: "排期",
    type: "date",
    config: { isRange: true },
  };
  const singleCol: ColumnDef = { id: "start", title: "开始", type: "date" };
  const endCol: ColumnDef = { id: "end", title: "结束", type: "date" };

  it("支持单范围日期列、双日期列、单点里程碑与未排期行", () => {
    const rowRange: RowData = {
      id: "r1",
      span: { start: day(2026, 12, 1), end: day(2026, 12, 4) },
    };
    expect(resolveTimelineSpan(rowRange, rangeCol, undefined, plugins)).toMatchObject({
      isMilestone: false,
      durationDays: 4,
    });

    const rowSingle: RowData = {
      id: "r2",
      start: { start: day(2026, 12, 6), end: day(2026, 12, 6) },
    };
    expect(resolveTimelineSpan(rowSingle, singleCol, undefined, plugins)).toMatchObject({
      isMilestone: true,
      durationDays: 1,
    });

    // 双日期列即使反向也自动规范化为 [min, max]
    const rowDual: RowData = {
      id: "r3",
      start: { start: day(2026, 12, 10), end: day(2026, 12, 10) },
      end: { start: day(2026, 12, 7), end: day(2026, 12, 7) },
    };
    const dualSpan = resolveTimelineSpan(rowDual, singleCol, endCol, plugins);
    expect(dualSpan).toMatchObject({
      isMilestone: false,
      startDayMs: day(2026, 12, 7),
      endDayMs: day(2026, 12, 10),
      durationDays: 4,
    });

    // 无日期行返回 null 进入未排期抽屉
    expect(resolveTimelineSpan({ id: "r4", span: null }, rangeCol, undefined, plugins)).toBeNull();
  });

  it("拖拽平移与左右缩边满足起止不反转约束，并保留原时分", () => {
    const orig = resolveTimelineSpan(
      { id: "r1", span: { start: day(2026, 12, 3, 9), end: day(2026, 12, 6, 18) } },
      rangeCol,
      undefined,
      plugins
    );
    assert(orig);

    // 整体右移 2 天
    const moved = computeDraggedDays(orig, "move", 2);
    expect(moved).toEqual({
      startDayMs: day(2026, 12, 5),
      endDayMs: day(2026, 12, 8),
      durationDays: 4,
    });

    // 左边向右拖超右边界时钳位到右边界（最短 1 天）
    const clampedLeft = computeDraggedDays(orig, "l", 10);
    expect(clampedLeft).toEqual({
      startDayMs: day(2026, 12, 6),
      endDayMs: day(2026, 12, 6),
      durationDays: 1,
    });

    // 右边向左拖超左边界时钳位到左边界
    const clampedRight = computeDraggedDays(orig, "r", -10);
    expect(clampedRight).toEqual({
      startDayMs: day(2026, 12, 3),
      endDayMs: day(2026, 12, 3),
      durationDays: 1,
    });

    // 生成回写补丁时保留原始 09:00 与 18:00
    const patch = buildTimelineDateUpdates(
      orig,
      moved.startDayMs,
      moved.endDayMs,
      rangeCol,
      undefined
    );
    expect(patch).toEqual([
      {
        columnId: "span",
        value: { start: day(2026, 12, 5, 9), end: day(2026, 12, 8, 18) },
      },
    ]);
  });

  it("移动缺少开始日期的里程碑保留空列，反向双列缩边仅修改对应的实际端点", () => {
    const orig = resolveTimelineSpan(
      { id: "r", end: { start: day(2026, 12, 2), end: null } },
      singleCol,
      endCol,
      plugins
    );
    assert(orig);
    expect(
      buildTimelineDateUpdates(orig, day(2026, 12, 5), day(2026, 12, 5), singleCol, endCol)
    ).toEqual([{ columnId: "end", value: { start: day(2026, 12, 5), end: day(2026, 12, 5) } }]);
    const readOnly = { ...singleCol, readonly: true };
    const endRange = { ...endCol, config: { isRange: true } };
    const row = {
      id: "r",
      start: day(2026, 12, 8),
      end: { start: day(2026, 12, 1), end: day(2026, 12, 4) },
    };
    const reversed = resolveTimelineSpan(row, readOnly, endRange, plugins);
    assert(reversed);
    expect(canDragSpan(reversed, "move")).toBe(false);
    expect(canDragSpan(reversed, "r")).toBe(false);
    expect(canDragSpan(reversed, "l")).toBe(true);
    expect(
      buildTimelineDateUpdates(
        reversed,
        day(2026, 12, 2),
        day(2026, 12, 8),
        readOnly,
        endRange,
        "l"
      )
    ).toEqual([{ columnId: "end", value: { start: day(2026, 12, 1), end: day(2026, 12, 2) } }]);
  });

  it("跨午夜的范围缩短到一天时保留固定端，跨夏令时平移保留本地时分", () => {
    const row = { id: "r", span: { start: day(2026, 3, 7, 17), end: day(2026, 3, 8, 9) } };
    const orig = resolveTimelineSpan(row, rangeCol, undefined, plugins);
    assert(orig);
    expect(
      buildTimelineDateUpdates(orig, day(2026, 3, 7), day(2026, 3, 7), rangeCol, undefined, "r")[0]
        .value
    ).toEqual({ start: day(2026, 3, 7, 17), end: day(2026, 3, 7, 17) });
    expect(
      buildTimelineDateUpdates(orig, day(2026, 3, 8), day(2026, 3, 9), rangeCol, undefined)[0].value
    ).toEqual({ start: day(2026, 3, 8, 17), end: day(2026, 3, 9, 9) });
  });

  it("跨月窗口正确切分月份表头色带", () => {
    const start = startOfLocalDay(day(2026, 11, 29));
    const bands = buildMonthBands(start, 6);
    expect(bands).toEqual([
      { key: "2026-11", year: 2026, month: 11, startOffset: 0, dayCount: 2 },
      { key: "2026-12", year: 2026, month: 12, startOffset: 2, dayCount: 4 },
    ]);
    expect(addLocalDays(start, 2)).toBe(day(2026, 12, 1));
  });
});
