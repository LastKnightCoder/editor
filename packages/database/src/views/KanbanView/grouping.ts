import dayjs from "dayjs";
import { databaseFallbackT, type DatabaseMessageKey } from "../../databaseMessages";
import type PluginManager from "../../PluginManager";
import type {
  CellValue,
  ColumnDef,
  KanbanDateBucketMode,
  KanbanViewConfig,
  RowData,
  SelectOption,
} from "../../types";
import type { RowGroup, ViewGroupingContext } from "../types";
import { formulaConfigOf, formulaEnumOf, isFormulaCell } from "../../core/formula";
import {
  emptyRelated,
  primaryColumnOf,
  RELATION_TYPE,
  relationConfigOf,
  relationIdsOf,
  relationTitlesOf,
  type RelatedTables,
} from "../../core/relations";
import type { DatePluginConfig, DateValue } from "../../plugins/DatePlugin";

export type KanbanGroupKind =
  | "select"
  | "multiSelect"
  | "boolean"
  | "date"
  | "relation"
  | "formula";

function bucketLabel(labelKey: DatabaseMessageKey) {
  return { labelKey, label: databaseFallbackT(labelKey) };
}
const pad2 = (n: number) => String(n).padStart(2, "0");

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
}

function fmtMD(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

/** 识别列可用于看板分组的语义类别；不支持的类型返回 null */
export function kanbanGroupKindOf(
  column: ColumnDef,
  plugins: PluginManager
): KanbanGroupKind | null {
  if (plugins.hasCapability(column.type, "singleOption")) return "select";
  if (plugins.hasCapability(column.type, "multiOption")) return "multiSelect";
  if (plugins.hasCapability(column.type, "boolean")) return "boolean";
  if (plugins.hasCapability(column.type, "date")) return "date";
  if (column.type === RELATION_TYPE) return "relation";
  if (column.type === "formula") {
    const cfg = formulaConfigOf(column);
    if (!cfg) return null;
    if (cfg.output === "boolean") return "formula";
    if (formulaEnumOf(cfg.expr) !== null) return "formula";
  }
  return null;
}

/** 读取多选单元格中有效的去重选项 ID 列表（按原序保留） */
export function readMultiSelectOptionIds(
  value: CellValue,
  validOptionIds?: ReadonlySet<string>
): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || seen.has(item)) continue;
    if (validOptionIds && !validOptionIds.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function isKanbanGroupableColumn(column: ColumnDef, plugins: PluginManager): boolean {
  return kanbanGroupKindOf(column, plugins) !== null;
}

/** 公式列或只读列不允许跨列拖拽回写与新建卡片写入 */
export function isKanbanGroupReadonly(column: ColumnDef, plugins: PluginManager): boolean {
  return Boolean(column.readonly) || kanbanGroupKindOf(column, plugins) === "formula";
}

function readDateStartMs(row: RowData, column: ColumnDef): number | null {
  const raw = row[column.id] as DateValue | number | null | undefined;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (
    raw &&
    typeof raw === "object" &&
    typeof raw.start === "number" &&
    Number.isFinite(raw.start)
  ) {
    return raw.start;
  }
  return null;
}

function endOfLocalWeekSunday(todayStartMs: number): number {
  const d = new Date(todayStartMs);
  const dow = d.getDay(); // 0=Sun..6=Sat
  const daysToSunday = dow === 0 ? 0 : 7 - dow;
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + daysToSunday,
    23,
    59,
    59,
    999
  ).getTime();
}

function nextMondayStart(todayStartMs: number): number {
  const d = new Date(todayStartMs);
  const dow = d.getDay();
  const daysToNextMon = dow === 0 ? 1 : 8 - dow;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysToNextMon, 0, 0, 0, 0).getTime();
}

function applyColumnOrder<T extends { key: string }>(
  items: T[],
  order: readonly string[] | undefined
): T[] {
  if (!order?.length) return items;
  const rank = new Map(order.map((key, idx) => [key, idx]));
  return [...items].sort((a, b) => {
    const ra = rank.get(a.key) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.key) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

function datePeriodBucket(
  ms: number,
  mode: Exclude<KanbanDateBucketMode, "smart">
): {
  key: string;
  label: string;
} {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  if (mode === "day") {
    return { key: `${y}-${m}-${day}`, label: `${y}-${m}-${day}` };
  }
  if (mode === "month") {
    return { key: `${y}-${m}`, label: `${y}-${m}` };
  }
  // week：对齐到当周周一
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(y, d.getMonth(), d.getDate() + diff);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  const key = `${mon.getFullYear()}-${pad2(mon.getMonth() + 1)}-${pad2(mon.getDate())}`;
  return {
    key,
    label: `${pad2(mon.getMonth() + 1)}/${pad2(mon.getDate())} – ${pad2(sun.getMonth() + 1)}/${pad2(sun.getDate())}`,
  };
}

/** 看板统一分桶：支持单选 / 多选 / 复选框 / 日期（智能桶或按天周月） / 关联 / 公式枚举或布尔 */
export function groupKanbanRows(
  ctx: ViewGroupingContext<KanbanViewConfig>,
  now: Date = new Date()
): RowGroup[] {
  const { rows, columns, columnMap, options, plugins, related = emptyRelated } = ctx;
  const column = columnMap.get(options?.groupColumnId ?? "");
  if (!column) return [];
  const kind = kanbanGroupKindOf(column, plugins);
  if (!kind) return [];

  let groups: RowGroup[] = [];

  if (kind === "select") {
    const selectOptions =
      (column.config as { options?: SelectOption[] } | undefined)?.options ?? [];
    const optionMap = new Map(selectOptions.map(option => [option.id, option]));
    const buckets = new Map(selectOptions.map(option => [option.id, [] as RowData[]]));
    const uncategorized: RowData[] = [];
    for (const row of rows) {
      const bucket = buckets.get(String(row[column.id]));
      (bucket ?? uncategorized).push(row);
    }
    if (uncategorized.length) {
      groups.push({
        key: "__uncategorized__",
        ...bucketLabel("kanban.uncategorized"),
        empty: true,
        rows: uncategorized,
        column,
        value: null,
      });
    }
    for (const id of new Set([...(options?.columnOrder ?? []), ...optionMap.keys()])) {
      const option = optionMap.get(id);
      if (option) {
        groups.push({
          key: id,
          label: option.name,
          rows: buckets.get(id) ?? [],
          column,
          value: id,
        });
      }
    }
  } else if (kind === "multiSelect") {
    const selectOptions =
      (column.config as { options?: SelectOption[] } | undefined)?.options ?? [];
    const optionMap = new Map(selectOptions.map(option => [option.id, option]));
    const validIds = new Set(optionMap.keys());
    const buckets = new Map(selectOptions.map(option => [option.id, [] as RowData[]]));
    const uncategorized: RowData[] = [];
    for (const row of rows) {
      const ids = readMultiSelectOptionIds(row[column.id], validIds);
      if (ids.length === 0) {
        uncategorized.push(row);
        continue;
      }
      for (const id of ids) {
        buckets.get(id)?.push(row);
      }
    }
    groups.push({
      key: "__uncategorized__",
      ...bucketLabel("kanban.uncategorized"),
      empty: true,
      rows: uncategorized,
      column,
      value: null,
    });
    for (const id of new Set([...(options?.columnOrder ?? []), ...optionMap.keys()])) {
      const option = optionMap.get(id);
      if (option) {
        groups.push({
          key: id,
          label: option.name,
          rows: buckets.get(id) ?? [],
          column,
          value: id,
        });
      }
    }
  } else if (kind === "boolean") {
    const todo: RowData[] = [];
    const done: RowData[] = [];
    for (const row of rows) {
      if (row[column.id] === true) done.push(row);
      else todo.push(row);
    }
    groups = applyColumnOrder<RowGroup>(
      [
        { key: "false", ...bucketLabel("kanban.bucket.todo"), rows: todo, column, value: false },
        { key: "true", ...bucketLabel("kanban.bucket.done"), rows: done, column, value: true },
      ],
      options?.columnOrder
    );
  } else if (kind === "date") {
    const mode: KanbanDateBucketMode = options?.dateBucketMode ?? "smart";
    if (mode === "smart") {
      const todayStart = startOfLocalDay(now);
      const weekEnd = endOfLocalWeekSunday(todayStart);
      const nextStart = nextMondayStart(todayStart);
      const overdue: RowData[] = [];
      const thisWeek: RowData[] = [];
      const upcoming: RowData[] = [];
      const none: RowData[] = [];

      for (const row of rows) {
        const ms = readDateStartMs(row, column);
        if (ms === null) {
          none.push(row);
        } else if (ms < todayStart) {
          overdue.push(row);
        } else if (ms <= weekEnd) {
          thisWeek.push(row);
        } else {
          upcoming.push(row);
        }
      }
      groups = [
        {
          key: "overdue",
          ...bucketLabel("kanban.bucket.overdue"),
          subLabel: `< ${fmtMD(todayStart)}`,
          rows: overdue,
          column,
          value: "overdue",
        },
        {
          key: "week",
          ...bucketLabel("kanban.bucket.thisWeek"),
          subLabel: `${fmtMD(todayStart)}–${fmtMD(weekEnd)}`,
          rows: thisWeek,
          column,
          value: "week",
        },
        {
          key: "next",
          ...bucketLabel("kanban.bucket.next"),
          subLabel: `≥ ${fmtMD(nextStart)}`,
          rows: upcoming,
          column,
          value: "next",
        },
        {
          key: "none",
          ...bucketLabel("kanban.bucket.noDate"),
          subLabel: "—",
          empty: true,
          rows: none,
          column,
          value: null,
        },
      ];
    } else {
      const buckets = new Map<string, RowGroup>();
      const none: RowData[] = [];
      for (const row of rows) {
        const ms = readDateStartMs(row, column);
        if (ms === null) {
          none.push(row);
          continue;
        }
        const { key, label } = datePeriodBucket(ms, mode);
        const existing = buckets.get(key);
        if (existing) existing.rows.push(row);
        else buckets.set(key, { key, label, rows: [row], column, value: key });
      }
      groups = [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
      if (none.length || groups.length === 0) {
        groups.push({
          key: "none",
          ...bucketLabel("kanban.bucket.noDate"),
          empty: true,
          rows: none,
          column,
          value: null,
        });
      }
    }
  } else if (kind === "relation") {
    const targetId = relationConfigOf(column).targetTableId;
    const targetTable =
      typeof targetId === "number"
        ? targetId === related.selfId
          ? { columns, rows: ctx.sourceRows ?? rows }
          : related.tables.get(targetId)
        : undefined;
    const targetPrimary = targetTable ? primaryColumnOf(targetTable.columns) : undefined;
    const titleById = new Map<string, string>();
    const orderedIds: string[] = [];

    if (targetTable) {
      for (const targetRow of targetTable.rows) {
        const title = targetPrimary
          ? plugins.getCellText(targetRow[targetPrimary.id], targetPrimary).trim()
          : targetRow.id;
        titleById.set(targetRow.id, title);
        orderedIds.push(targetRow.id);
      }
    }

    const buckets = new Map<string, RowData[]>(orderedIds.map(id => [id, []]));
    const unlinked: RowData[] = [];
    for (const row of rows) {
      const ids = relationIdsOf(row[column.id]);
      if (ids.length === 0) {
        unlinked.push(row);
        continue;
      }
      const primaryRelId = ids[0];
      const bucket = buckets.get(primaryRelId);
      if (bucket) {
        bucket.push(row);
      } else {
        buckets.set(primaryRelId, [row]);
        orderedIds.push(primaryRelId);
        const derivedTitles = relationTitlesOf(row, column.id);
        titleById.set(primaryRelId, derivedTitles[0] || primaryRelId);
      }
    }

    const relGroups: RowGroup[] = orderedIds.map(id => ({
      key: id,
      ...(titleById.get(id) === ""
        ? bucketLabel("common.unnamed")
        : { label: titleById.get(id) ?? id }),
      rows: buckets.get(id) ?? [],
      column,
      value: id,
    }));
    groups = applyColumnOrder(relGroups, options?.columnOrder);
    if (unlinked.length || groups.length === 0) {
      groups.push({
        key: "__uncategorized__",
        ...bucketLabel("kanban.bucket.unlinked"),
        empty: true,
        rows: unlinked,
        column,
        value: null,
      });
    }
  } else if (kind === "formula") {
    const cfg = formulaConfigOf(column);
    const readVal = (row: RowData) => {
      const raw = row[column.id];
      return isFormulaCell(raw) ? raw.value : raw;
    };
    if (cfg?.output === "boolean") {
      const todo: RowData[] = [];
      const done: RowData[] = [];
      const empty: RowData[] = [];
      for (const row of rows) {
        const val = readVal(row);
        if (val === true) done.push(row);
        else if (val === false) todo.push(row);
        else empty.push(row);
      }
      groups = [
        { key: "false", ...bucketLabel("kanban.bucket.no"), rows: todo, column, value: false },
        { key: "true", ...bucketLabel("kanban.bucket.yes"), rows: done, column, value: true },
      ];
      if (empty.length) {
        groups.push({
          key: "__uncategorized__",
          ...bucketLabel("kanban.uncategorized"),
          empty: true,
          rows: empty,
          column,
          value: null,
        });
      }
    } else {
      const words = formulaEnumOf(cfg?.expr) ?? [];
      const buckets = new Map<string, RowData[]>(words.map(w => [w, []]));
      const empty: RowData[] = [];
      for (const row of rows) {
        const val = readVal(row);
        const text = typeof val === "string" ? val.trim() : "";
        if (!text) {
          empty.push(row);
          continue;
        }
        const existing = buckets.get(text);
        if (existing) existing.push(row);
        else buckets.set(text, [row]);
      }
      for (const [word, list] of buckets.entries()) {
        groups.push({ key: word, label: word, rows: list, column, value: word });
      }
      if (empty.length) {
        groups.push({
          key: "__uncategorized__",
          ...bucketLabel("kanban.uncategorized"),
          empty: true,
          rows: empty,
          column,
          value: null,
        });
      }
    }
  }

  if (options?.hideEmptyColumns) {
    const nonEmpty = groups.filter(group => group.rows.length > 0);
    if (nonEmpty.length > 0) return nonEmpty;
  }
  return groups;
}

/** 拖拽或列内新建卡片时，把目标分桶转成要写回的单元格值；只读列返回 undefined */
export function resolveKanbanDropValue(
  groupColumn: ColumnDef,
  bucketValue: CellValue,
  row: RowData | null,
  plugins: PluginManager,
  dateBucketMode: KanbanDateBucketMode = "smart",
  now: Date = new Date(),
  sourceBucketValue?: CellValue
): CellValue | undefined {
  if (isKanbanGroupReadonly(groupColumn, plugins)) return undefined;
  const kind = kanbanGroupKindOf(groupColumn, plugins);
  if (!kind) return undefined;

  if (kind === "select") {
    return bucketValue ?? null;
  }
  if (kind === "multiSelect") {
    const selectOptions =
      (groupColumn.config as { options?: SelectOption[] } | undefined)?.options ?? [];
    const validIds = new Set(selectOptions.map(option => option.id));
    if (bucketValue === null || bucketValue === undefined || bucketValue === "") {
      // 对齐 Notion：拖入「未分类」清空全部标签；列内新建则为空数组
      return [];
    }
    const target = String(bucketValue);
    if (!row) return [target];
    const currentIds = readMultiSelectOptionIds(row[groupColumn.id], validIds);
    const source =
      typeof sourceBucketValue === "string" && sourceBucketValue !== "" ? sourceBucketValue : null;
    if (!source) {
      return currentIds.includes(target) ? currentIds : [...currentIds, target];
    }
    if (source === target) return undefined;
    // 仅替换来源列标签，保留其余标签；若目标标签已存在则移除来源标签去重
    const next: string[] = [];
    let inserted = false;
    for (const id of currentIds) {
      if (id === source) {
        if (!currentIds.includes(target) && !inserted) {
          next.push(target);
          inserted = true;
        }
        continue;
      }
      if (!next.includes(id)) next.push(id);
    }
    if (!inserted && !next.includes(target)) next.push(target);
    return next;
  }
  if (kind === "boolean") {
    return Boolean(bucketValue);
  }
  if (kind === "relation") {
    const ids = relationIdsOf(row?.[groupColumn.id]);
    if (!bucketValue) return ids.length > 1 ? undefined : [];
    const target = String(bucketValue);
    return relationConfigOf(groupColumn).limit === "one"
      ? [target]
      : [...new Set([target, ...ids.slice(1)])];
  }
  if (kind === "date") {
    if (
      bucketValue === null ||
      bucketValue === undefined ||
      bucketValue === "" ||
      bucketValue === "none"
    ) {
      return null;
    }
    const todayStart = startOfLocalDay(now);
    let targetStart: number | null = null;
    if (dateBucketMode === "smart") {
      if (bucketValue === "overdue") targetStart = dayjs(todayStart).subtract(1, "day").valueOf();
      else if (bucketValue === "week") targetStart = todayStart;
      else if (bucketValue === "next") targetStart = nextMondayStart(todayStart);
    } else if (typeof bucketValue === "string") {
      const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(bucketValue);
      if (m) {
        targetStart = new Date(
          Number(m[1]),
          Number(m[2]) - 1,
          Number(m[3] ?? 1),
          0,
          0,
          0,
          0
        ).getTime();
      }
    }
    if (targetStart === null) return null;

    const dateConfig = groupColumn.config as DatePluginConfig | undefined;
    const isRange = Boolean(dateConfig?.isRange);
    const prev = row?.[groupColumn.id] as DateValue | undefined;
    const previousStart = prev?.start;
    if (typeof previousStart !== "number") return { start: targetStart, end: targetStart };
    const delta = dayjs(targetStart).diff(dayjs(previousStart).startOf("day"), "day");
    const start = dateConfig?.showTime
      ? dayjs(previousStart).add(delta, "day").valueOf()
      : targetStart;
    if (!isRange) return { start, end: start };
    if (typeof prev?.end !== "number") return { start, end: null };
    const end = dateConfig?.showTime
      ? start + Math.max(0, prev.end - previousStart)
      : dayjs(prev.end).add(delta, "day").startOf("day").valueOf();
    return { start, end };
  }
  return undefined;
}

export interface KanbanSwimlane {
  key: string;
  label: string;
  labelKey?: DatabaseMessageKey;
  empty?: boolean;
  value: CellValue;
  column: ColumnDef;
  groups: RowGroup[];
  totalCount: number;
}

/** 将分好列的看板进一步按次级字段拆分成泳道 */
export function buildKanbanSwimlanes(
  columnGroups: RowGroup[],
  swimlaneColumn: ColumnDef,
  columns: ColumnDef[],
  plugins: PluginManager,
  related: RelatedTables = emptyRelated,
  sourceRows?: RowData[],
  now: Date = new Date()
): KanbanSwimlane[] {
  // 多选分列时同一行会出现在多列，按 row.id 去重确保泳道计数与分组无重复
  const uniqueRows: RowData[] = [];
  const seenIds = new Set<string>();
  for (const group of columnGroups) {
    for (const row of group.rows) {
      if (seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      uniqueRows.push(row);
    }
  }
  const swimBuckets = groupKanbanRows(
    {
      rows: uniqueRows,
      sourceRows,
      columns,
      columnMap: new Map(columns.map(c => [c.id, c])),
      options: { groupColumnId: swimlaneColumn.id },
      plugins,
      related,
    },
    now
  );

  return swimBuckets.map(swim => {
    const rowIdSet = new Set(swim.rows.map(r => r.id));
    const slicedGroups = columnGroups.map(colGroup => ({
      ...colGroup,
      rows: colGroup.rows.filter(r => rowIdSet.has(r.id)),
    }));
    return {
      key: swim.key,
      label: swim.label,
      labelKey: swim.labelKey,
      empty: swim.empty,
      value: swim.value ?? null,
      column: swimlaneColumn,
      groups: slicedGroups,
      totalCount: swim.rows.length,
    };
  });
}
