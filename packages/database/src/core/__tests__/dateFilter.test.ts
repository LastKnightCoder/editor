import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatDateFilterPreview,
  hasRelativeDateFilter,
  localDayKey,
  matchDateRange,
  matchDateTimestamp,
  resolveDateFilterBounds,
  type RelativeDateFilterValue,
} from "../dateFilter";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import { createDatabaseStore } from "../../DatabaseStore";
import { emptyQuery, projectDatabase } from "../projection";
import { planFill, snapshotRangeValues } from "../fill";
import type { RelatedTables } from "../relations";
import type { CellPlugin, ColumnDef, FilterGroup } from "../../types";

const localDate = (y: number, m: number, d: number, hh = 0, mm = 0) =>
  new Date(y, m - 1, d, hh, mm, 0, 0);

const ts = (y: number, m: number, d: number, hh = 0, mm = 0) =>
  localDate(y, m, d, hh, mm).getTime();

afterEach(() => vi.useRealTimers());

describe("dateFilter 纯函数契约", () => {
  const now = localDate(2026, 12, 2, 15, 30); // 周三

  it("自然周按周一至周日解析，跨月与今年边界准确", () => {
    const thisWeek = resolveDateFilterBounds({ kind: "relative", preset: "thisWeek" }, now)!;
    expect(localDayKey(new Date(thisWeek.start))).toBe("2026-11-30");
    expect(localDayKey(new Date(thisWeek.end))).toBe("2026-12-06");

    const lastWeek = resolveDateFilterBounds({ kind: "relative", preset: "lastWeek" }, now)!;
    expect(localDayKey(new Date(lastWeek.start))).toBe("2026-11-23");
    expect(localDayKey(new Date(lastWeek.end))).toBe("2026-11-29");

    const nextMonth = resolveDateFilterBounds({ kind: "relative", preset: "nextMonth" }, now)!;
    expect(localDayKey(new Date(nextMonth.start))).toBe("2027-01-01");
    expect(localDayKey(new Date(nextMonth.end))).toBe("2027-01-31");

    const thisYear = resolveDateFilterBounds({ kind: "relative", preset: "thisYear" }, now)!;
    expect(localDayKey(new Date(thisYear.start))).toBe("2026-01-01");
    expect(localDayKey(new Date(thisYear.end))).toBe("2026-12-31");
  });

  it("滚动窗口含今天，并正确处理月末溢出（3月31日减1月）", () => {
    const past7 = resolveDateFilterBounds(
      { kind: "relative", direction: "past", amount: 7, unit: "day" },
      now
    )!;
    expect(localDayKey(new Date(past7.start))).toBe("2026-11-26");
    expect(localDayKey(new Date(past7.end))).toBe("2026-12-02");

    const next7 = resolveDateFilterBounds(
      { kind: "relative", direction: "next", amount: 7, unit: "day" },
      now
    )!;
    expect(localDayKey(new Date(next7.start))).toBe("2026-12-02");
    expect(localDayKey(new Date(next7.end))).toBe("2026-12-08");

    const march31 = localDate(2026, 3, 31, 10, 0);
    const pastMonth = resolveDateFilterBounds(
      { kind: "relative", direction: "past", amount: 1, unit: "month" },
      march31
    )!;
    // 3月31日减1月钳制到2月28日，再加1天含今天 -> 3月1日 ~ 3月31日
    expect(localDayKey(new Date(pastMonth.start))).toBe("2026-03-01");
    expect(localDayKey(new Date(pastMonth.end))).toBe("2026-03-31");
  });

  it("按本地自然日匹配，带时间的时间戳与旧绝对日期格式均兼容", () => {
    const todayVal: RelativeDateFilterValue = { kind: "relative", preset: "today" };
    expect(matchDateTimestamp(ts(2026, 12, 2, 21, 45), "is", todayVal, now)).toBe(true);
    expect(matchDateTimestamp(ts(2026, 12, 1, 23, 59), "before", todayVal, now)).toBe(true);
    expect(matchDateTimestamp(ts(2026, 12, 2, 0, 1), "before", todayVal, now)).toBe(false);
    expect(matchDateTimestamp(ts(2026, 12, 3, 8, 0), "after", todayVal, now)).toBe(true);

    // 旧绝对日期 { start, end }：带时间也按同一自然日命中
    const legacyExact = { start: ts(2026, 12, 5, 0, 0), end: ts(2026, 12, 5, 0, 0) };
    expect(matchDateTimestamp(ts(2026, 12, 5, 18, 30), "is", legacyExact, now)).toBe(true);
    expect(matchDateTimestamp(ts(2026, 12, 4, 23, 59), "is", legacyExact, now)).toBe(false);
  });

  it("区间列「是」采用重叠判定，边界操作符按区间整体收敛", () => {
    const thisWeek: RelativeDateFilterValue = { kind: "relative", preset: "thisWeek" }; // 11/30 ~ 12/06
    // 横跨本周
    expect(matchDateRange(ts(2026, 11, 28), ts(2026, 12, 8), "is", thisWeek, now)).toBe(true);
    // 跨入本周
    expect(matchDateRange(ts(2026, 11, 28), ts(2026, 12, 1), "is", thisWeek, now)).toBe(true);
    // 完全在本周之前
    expect(matchDateRange(ts(2026, 11, 20), ts(2026, 11, 29), "is", thisWeek, now)).toBe(false);
    expect(matchDateRange(ts(2026, 11, 20), ts(2026, 11, 29), "before", thisWeek, now)).toBe(true);
    // 跨入本周的不算「早于本周」
    expect(matchDateRange(ts(2026, 11, 28), ts(2026, 12, 1), "before", thisWeek, now)).toBe(false);
    // 完全在本周之后
    expect(matchDateRange(ts(2026, 12, 7), ts(2026, 12, 10), "after", thisWeek, now)).toBe(true);
  });

  it("预览文本随操作符给出精确端点，并准确检测嵌套条件组中的相对日期", () => {
    const thisWeek: RelativeDateFilterValue = { kind: "relative", preset: "thisWeek" };
    expect(formatDateFilterPreview(thisWeek, "是", now)).toBe("11/30–12/06");
    expect(formatDateFilterPreview(thisWeek, "早于", now)).toBe("11/30");
    expect(formatDateFilterPreview(thisWeek, "晚于", now)).toBe("12/06");

    const nested: FilterGroup = {
      id: "root",
      type: "group",
      logic: "and",
      children: [
        {
          id: "g1",
          type: "group",
          logic: "or",
          children: [
            { id: "c1", type: "condition", fieldId: "due", operator: "是", value: thisWeek },
          ],
        },
      ],
    };
    expect(hasRelativeDateFilter(nested)).toBe(true);
    expect(
      hasRelativeDateFilter({
        id: "root",
        type: "group",
        logic: "and",
        children: [
          {
            id: "c1",
            type: "condition",
            fieldId: "due",
            operator: "是",
            value: { start: 100, end: 100 },
          },
        ],
      })
    ).toBe(false);
  });

  it("损坏的筛选值与无效时间戳不会命中行，开放或反向日期区间仍可比较", () => {
    const today = { kind: "relative", preset: "today" };
    for (const invalid of [NaN, Infinity, -Infinity, 1e100]) {
      expect(matchDateTimestamp(invalid, "is", today, now)).toBe(false);
      expect(resolveDateFilterBounds({ start: invalid, end: invalid }, now)).toBeNull();
    }
    expect(resolveDateFilterBounds(null, now)).toBeNull();
    expect(resolveDateFilterBounds({ broken: true }, now)).toBeNull();
    expect(
      resolveDateFilterBounds(
        { kind: "relative", preset: "broken", direction: "past", amount: 3, unit: "day" },
        now
      )
    ).toBeNull();
    expect(matchDateRange(ts(2026, 12, 3), ts(2026, 12, 1), "is", today, now)).toBe(true);
    expect(matchDateRange(null, ts(2026, 12, 2), "is", today, now)).toBe(true);
    expect(matchDateRange(ts(2026, 12, 2), null, "is", today, now)).toBe(true);
  });

  it("单日期列保留历史端点筛选的语义，嵌套 OR 不会被旧操作符放行", () => {
    const plugins = new PluginManager();
    plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
    const column: ColumnDef = { id: "d", title: "日期", type: "date", config: { isRange: false } };
    const rows = [
      { id: "a", d: { start: ts(2026, 12, 2), end: ts(2026, 12, 4) } },
      { id: "b", d: { start: ts(2026, 12, 3), end: ts(2026, 12, 5) } },
    ];
    const filters: FilterGroup = {
      id: "root",
      type: "group",
      logic: "or",
      children: [
        {
          id: "nested",
          type: "group",
          logic: "and",
          children: [
            {
              id: "c",
              type: "condition",
              fieldId: "d",
              operator: "结束日期不晚于",
              value: { start: ts(2026, 12, 4), end: null },
            },
          ],
        },
      ],
    };
    const projection = projectDatabase(
      rows,
      [column],
      { columnOrder: ["d"], rowOrder: ["a", "b"], sorts: [], filters },
      emptyQuery,
      plugins
    );
    expect(projection.rowIds).toEqual(["a"]);
  });

  it("公式与多值日期引用通过真实投影筛选，保留原样显示和历史文本条件", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const plugins = new PluginManager();
    plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
    const dateColumn: ColumnDef = { id: "d", title: "日期", type: "date" };
    const columns: ColumnDef[] = [
      dateColumn,
      {
        id: "f",
        title: "公式",
        type: "formula",
        config: { output: "date", expr: { kind: "column", columnId: "d" } },
      },
      { id: "r", title: "关联", type: "relation", config: { targetTableId: 7, limit: "many" } },
      {
        id: "l",
        title: "引用",
        type: "lookup",
        config: { relationColumnId: "r", targetColumnId: "d", op: "show" },
      },
      {
        id: "lf",
        title: "引用公式",
        type: "lookup",
        config: { relationColumnId: "r", targetColumnId: "f", op: "show" },
      },
    ];
    const rows = [
      { id: "match", d: { start: ts(2026, 12, 2, 18), end: null }, r: ["later", "today"] },
      { id: "other", d: { start: ts(2026, 12, 3), end: null }, r: ["later"] },
      { id: "empty", d: null, r: [] },
    ];
    const related: RelatedTables = {
      tables: new Map([
        [
          7,
          {
            id: 7,
            title: "目标表",
            columns: columns.slice(0, 2),
            rows: [
              { id: "today", d: { start: ts(2026, 12, 2, 12), end: null } },
              { id: "later", d: { start: ts(2026, 12, 3), end: null } },
            ],
          },
        ],
      ]),
      missing: new Set(),
    };
    const project = (fieldId: string, operator: string, value: unknown, snapshot = related) =>
      projectDatabase(
        rows,
        columns,
        {
          columnOrder: columns.map(column => column.id),
          rowOrder: rows.map(row => row.id),
          sorts: [],
          filters: {
            id: "root",
            type: "group",
            logic: "and",
            children: [
              {
                id: "nested",
                type: "group",
                logic: "or",
                children: [{ id: "c", type: "condition", fieldId, operator, value }],
              },
            ],
          },
        },
        emptyQuery,
        plugins,
        undefined,
        snapshot
      );
    for (const fieldId of ["f", "l", "lf"]) {
      expect(project(fieldId, "是", { kind: "relative", preset: "today" }).rowIds).toEqual([
        "match",
      ]);
    }
    expect(project("l", "早于", { start: ts(2026, 12, 3), end: null }).rowIds).toEqual(["match"]);
    expect(project("l", "为空", null).rowIds).toEqual(["empty"]);
    expect(project("l", "不为空", null).rowIds).toEqual(["match", "other"]);
    const raw = project("l", "不为空", null).allRows[0].l;
    expect(raw).toMatchObject({
      values: [
        { start: ts(2026, 12, 3), end: null },
        { start: ts(2026, 12, 2, 12), end: null },
      ],
    });
    const previousText = plugins.getCellText(raw, columns[3]);
    expect(project("l", "等于", previousText).rowIds).toEqual(["match"]);
    expect(rows[0]).not.toHaveProperty("l");
    for (const snapshot of [
      { tables: new Map(), missing: new Set<number>() },
      { tables: new Map(), missing: new Set([7]) },
    ]) {
      expect(project("l", "是", { kind: "relative", preset: "today" }, snapshot).rowIds).toEqual(
        []
      );
      expect(
        project("l", "结束日期不晚于", { start: ts(2026, 12, 3), end: null }, snapshot).rowIds
      ).toEqual([]);
    }
  });

  it("跨天刷新撤销旧填充会话，保留历史并收敛选区、勾选和定位", () => {
    vi.useFakeTimers();
    vi.setSystemTime(localDate(2026, 12, 3, 12));
    const plugins = new PluginManager();
    plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
    const columns: ColumnDef[] = [
      { id: "d", title: "日期", type: "date" },
      { id: "n", title: "数值", type: "number" },
    ];
    const rows = [
      { id: "new", d: { start: ts(2026, 12, 3), end: null }, n: 100 },
      { id: "old", d: { start: ts(2026, 12, 2), end: null }, n: 0 },
    ];
    const store = createDatabaseStore(
      columns,
      rows,
      {
        columnOrder: ["d", "n"],
        rowOrder: ["new", "old"],
        sorts: [],
        filters: {
          id: "root",
          type: "group",
          logic: "and",
          children: [
            {
              id: "c",
              type: "condition",
              fieldId: "d",
              operator: "是",
              value: { kind: "relative", direction: "past", amount: 2, unit: "day" },
            },
          ],
        },
      },
      [],
      undefined,
      plugins
    );
    const source = { rowIds: ["new"], columnIds: ["n"] };
    const target = { direction: "down" as const, range: { rowIds: ["old"], columnIds: ["n"] } };
    const sourceSnapshot = snapshotRangeValues(store.getState().rows, source);
    const plan = planFill(
      { columns, rows, plugins, related: store.getState().related },
      source,
      target,
      { mode: "copy", sourceSnapshot }
    );
    store.getState().applyCellChanges(plan.changes);
    store.getState().setLastFill({
      source,
      target,
      sourceSnapshot,
      mode: "copy",
      modes: plan.modes,
      historyRevision: store.getState().historyRevision,
    });
    store.getState().requestCellReveal({ rowId: "old", columnId: "n" });
    store.getState().startEditing("old", "n");
    store.getState().setCheckedRowIds(["old", "new"]);
    store.getState().setBatchFeedback({ kind: "duplicated", count: 1, nonce: 1 });
    const before = store.getState();
    vi.setSystemTime(localDate(2026, 12, 4, 12));
    store.getState().refreshProjection();
    const after = store.getState();
    expect(after.projection.rowIds).toEqual(["new"]);
    expect(after.lastFill).toBeNull();
    expect(after.cellRevealRequest).toBeNull();
    expect(after.batchFeedback).toBeNull();
    expect(after.editingCell).toBeNull();
    expect(after.checkedRowIds).toEqual(["new"]);
    expect(after.rows).toBe(before.rows);
    expect(after.history).toBe(before.history);
    expect(after.historyRevision).toBe(before.historyRevision);
    expect(after.lastChange).toBe(before.lastChange);
  });
});
