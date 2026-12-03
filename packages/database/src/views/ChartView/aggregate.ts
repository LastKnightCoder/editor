import { startOfWeek } from "@tau/shared/calendar-utils";
import type PluginManager from "../../PluginManager";
import type {
  ChartAggOp,
  ChartDateBucket,
  ChartSortMode,
  ChartViewConfig,
  ChartViewKind,
  ColumnDef,
  RowData,
  SelectOption,
} from "../../types";
import { isFormulaCell } from "../../core/formula";
import { RELATION_TYPE, isLookupCell, relationTitlesOf } from "../../core/relations";
import type { DateValue } from "../../plugins/DatePlugin";

export const CHART_VIEW_KINDS: readonly ChartViewKind[] = [
  "bar",
  "line",
  "combo",
  "donut",
  "scatter",
  "radar",
  "funnel",
  "treemap",
  "heatmap",
  "kpi",
];

export const CHART_AGG_OPS: readonly ChartAggOp[] = ["count", "sum", "avg", "median", "min", "max"];
export const CHART_DATE_BUCKETS: readonly ChartDateBucket[] = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
];

export interface ResolvedChartConfig {
  kind: ChartViewKind;
  dimensionColumnId: string;
  dateBucket: ChartDateBucket;
  agg: ChartAggOp;
  valueColumnId: string;
  splitColumnId: string;
  secondaryValueColumnId: string;
  sizeColumnId: string;
  sort: ChartSortMode;
  horizontal: boolean;
  stacked: boolean;
  area: boolean;
  solidPie: boolean;
  showLabels: boolean;
  showReferenceLine: boolean;
  heatmapWeeks: number;
  kpiTarget?: number;
  configCollapsed: boolean;
}

const EXCLUDED_DIM_TYPES = new Set(["image", "file", "attachment", "unsupported"]);

export function isNumericColumn(column: ColumnDef, plugins: PluginManager): boolean {
  return plugins.getValueType(column) === "number";
}

export function isDateColumn(column: ColumnDef, plugins: PluginManager): boolean {
  return plugins.hasCapability(column.type, "date") || plugins.getValueType(column) === "date";
}

export function numericColumnsOf(
  columns: readonly ColumnDef[],
  plugins: PluginManager
): ColumnDef[] {
  return columns.filter(col => isNumericColumn(col, plugins));
}

export function dateColumnsOf(columns: readonly ColumnDef[], plugins: PluginManager): ColumnDef[] {
  return columns.filter(col => isDateColumn(col, plugins));
}

export function dimensionColumnsOf(columns: readonly ColumnDef[]): ColumnDef[] {
  return columns.filter(col => !EXCLUDED_DIM_TYPES.has(col.type));
}

export function chartDimensionPatch(
  kind: ChartViewKind,
  columnId: string | undefined
): Partial<ChartViewConfig> {
  if (kind === "scatter") return { scatterXColumnId: columnId };
  if (kind === "heatmap") return { heatmapDateColumnId: columnId };
  return { dimensionColumnId: columnId };
}

/** Empty ids mark automatic selection in the per-shape format. */
export function changeChartKind(raw: ChartViewConfig, kind: ChartViewKind): ChartViewConfig {
  const next = { ...raw, kind };
  if (
    raw.kind === "scatter" &&
    raw.scatterXColumnId === undefined &&
    raw.scatterYColumnId === undefined
  ) {
    next.scatterXColumnId = raw.dimensionColumnId ?? "";
    next.scatterYColumnId = raw.secondaryValueColumnId ?? "";
  }
  if (raw.kind === "heatmap") next.heatmapDateColumnId ??= raw.dimensionColumnId ?? "";
  if (kind === "scatter") {
    next.scatterXColumnId ??= "";
    next.scatterYColumnId ??= "";
  }
  if (kind === "heatmap") next.heatmapDateColumnId ??= "";
  return next;
}

export function resolveChartConfig(
  raw: ChartViewConfig | undefined,
  columns: readonly ColumnDef[],
  plugins: PluginManager
): ResolvedChartConfig {
  const dims = dimensionColumnsOf(columns);
  const nums = numericColumnsOf(columns, plugins);
  const dates = dateColumnsOf(columns, plugins);
  const colIds = new Set(columns.map(c => c.id));

  const kind: ChartViewKind = raw?.kind && CHART_VIEW_KINDS.includes(raw.kind) ? raw.kind : "bar";

  const pickValid = (id: string | undefined, pool: readonly ColumnDef[]): string => {
    if (id && colIds.has(id) && pool.some(c => c.id === id)) return id;
    return "";
  };

  const dimensionPool = kind === "scatter" ? nums : kind === "heatmap" ? dates : dims;
  const dimensionId =
    kind === "scatter"
      ? (raw?.scatterXColumnId ?? raw?.dimensionColumnId)
      : kind === "heatmap"
        ? (raw?.heatmapDateColumnId ?? raw?.dimensionColumnId)
        : raw?.dimensionColumnId;
  let dimensionColumnId = pickValid(dimensionId, dimensionPool);
  if (!dimensionColumnId) {
    if (kind === "heatmap") {
      dimensionColumnId = dates[0]?.id ?? "";
    } else if (kind === "line" || kind === "combo") {
      dimensionColumnId =
        dates[0]?.id ??
        dims.find(c => plugins.hasCapability(c.type, "singleOption"))?.id ??
        dims[0]?.id ??
        "";
    } else if (kind === "scatter") {
      dimensionColumnId = nums[0]?.id ?? "";
    } else {
      dimensionColumnId =
        dims.find(c => plugins.hasCapability(c.type, "singleOption"))?.id ??
        dims.find(c => !c.isPrimary)?.id ??
        dims[0]?.id ??
        "";
    }
  }

  let valueColumnId = pickValid(raw?.valueColumnId, nums);
  if (!valueColumnId) valueColumnId = nums[0]?.id ?? "";

  const agg: ChartAggOp =
    raw?.agg && CHART_AGG_OPS.includes(raw.agg)
      ? raw.agg === "count" || valueColumnId
        ? raw.agg
        : "count"
      : valueColumnId
        ? "sum"
        : "count";

  const splitColumnId = pickValid(raw?.splitColumnId, dims);

  let secondaryValueColumnId = pickValid(
    kind === "scatter"
      ? (raw?.scatterYColumnId ??
          (raw?.scatterXColumnId === undefined && pickValid(raw?.dimensionColumnId, nums)
            ? raw?.secondaryValueColumnId
            : undefined))
      : raw?.secondaryValueColumnId,
    nums
  );
  if (!secondaryValueColumnId && kind === "scatter") {
    secondaryValueColumnId = nums.find(c => c.id !== dimensionColumnId)?.id ?? nums[0]?.id ?? "";
  }

  const sizeColumnId = pickValid(raw?.sizeColumnId, nums);

  return {
    kind,
    dimensionColumnId,
    dateBucket:
      raw?.dateBucket && CHART_DATE_BUCKETS.includes(raw.dateBucket) ? raw.dateBucket : "month",
    agg,
    valueColumnId,
    splitColumnId,
    secondaryValueColumnId,
    sizeColumnId,
    sort: raw?.sort === "asc" || raw?.sort === "label" ? raw.sort : "desc",
    horizontal: Boolean(raw?.horizontal),
    stacked: raw?.stacked !== false,
    area: raw?.area !== false,
    solidPie: Boolean(raw?.solidPie),
    showLabels: raw?.showLabels !== false,
    showReferenceLine: Boolean(raw?.showReferenceLine),
    heatmapWeeks:
      typeof raw?.heatmapWeeks === "number" && Number.isFinite(raw.heatmapWeeks)
        ? Math.max(8, Math.min(52, Math.floor(raw.heatmapWeeks)))
        : 20,
    kpiTarget:
      typeof raw?.kpiTarget === "number" && Number.isFinite(raw.kpiTarget) && raw.kpiTarget > 0
        ? raw.kpiTarget
        : undefined,
    configCollapsed: Boolean(raw?.configCollapsed),
  };
}

export function extractNumericValue(
  row: RowData,
  column: ColumnDef,
  plugins: PluginManager
): number | null {
  const raw = row[column.id];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (isFormulaCell(raw)) {
    return typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : null;
  }
  if (isLookupCell(raw)) {
    return typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : null;
  }
  const scalar = plugins.getPlugin(column.type)?.toScalar?.(raw, column);
  if (typeof scalar === "number" && Number.isFinite(scalar)) return scalar;
  return null;
}

export function extractDateTimestamp(
  row: RowData,
  column: ColumnDef,
  plugins: PluginManager
): number | null {
  const raw = row[column.id];
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (isFormulaCell(raw)) {
    return typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : null;
  }
  if (isLookupCell(raw)) {
    if (typeof raw.value === "number" && Number.isFinite(raw.value)) return raw.value;
    for (const item of raw.values) {
      if (typeof item === "number" && Number.isFinite(item)) return item;
      if (item && typeof item === "object" && "start" in item) {
        const s = (item as DateValue).start;
        if (typeof s === "number" && Number.isFinite(s)) return s;
      }
    }
    return null;
  }
  if (typeof raw === "object" && "start" in raw) {
    const start = (raw as DateValue).start;
    if (typeof start === "number" && Number.isFinite(start)) return start;
  }
  const scalar = plugins.getPlugin(column.type)?.toScalar?.(raw, column);
  return typeof scalar === "number" && Number.isFinite(scalar) ? scalar : null;
}

export function formatDateBucket(ts: number, bucket: ChartDateBucket): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  switch (bucket) {
    case "day":
      return `${y}-${m}-${day}`;
    case "week": {
      const monday = startOfWeek(d);
      const wy = monday.getFullYear();
      const wm = String(monday.getMonth() + 1).padStart(2, "0");
      const wd = String(monday.getDate()).padStart(2, "0");
      return `${wy}-${wm}-${wd}`;
    }
    case "month":
      return `${y}-${m}`;
    case "quarter":
      return `${y}-Q${Math.floor(d.getMonth() / 3) + 1}`;
    case "year":
      return String(y);
  }
}

export function aggregateValues(
  values: readonly number[],
  op: ChartAggOp,
  rowCount: number
): number {
  if (op === "count") return rowCount;
  if (!values.length) return 0;
  switch (op) {
    case "sum":
      return finiteMetric(values.reduce((acc, v) => acc + v, 0));
    case "avg":
      return finiteMetric(values.reduce((acc, v) => acc + v, 0) / values.length);
    case "min":
      return values.reduce((min, value) => Math.min(min, value), Infinity);
    case "max":
      return values.reduce((max, value) => Math.max(max, value), -Infinity);
    case "median": {
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const med = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      return finiteMetric(med);
    }
  }
}

function finiteMetric(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

type DimensionLabels = { empty: string; yes: string; no: string };

/** 空串仅表示缺失；本地化显示名不参与身份判定。 */
function dimensionReader(
  column: ColumnDef,
  plugins: PluginManager,
  bucket: ChartDateBucket,
  labels: DimensionLabels
): (row: RowData) => string[] {
  if (isDateColumn(column, plugins))
    return row => {
      const ts = extractDateTimestamp(row, column, plugins);
      return [ts === null ? "" : formatDateBucket(ts, bucket)];
    };
  if (plugins.getValueType(column) === "boolean" || plugins.hasCapability(column.type, "boolean"))
    return row => {
      const raw = row[column.id];
      const value = isFormulaCell(raw) ? raw.value : raw;
      return [value == null ? "" : value ? labels.yes : labels.no];
    };
  if (column.type === "select" || column.type === "multiSelect") {
    const options = (column.config as { options?: SelectOption[] } | undefined)?.options ?? [];
    const names = new Map(options.map(opt => [opt.id, opt.name]));
    return row => {
      const raw = row[column.id];
      const ids = Array.isArray(raw) ? raw : [raw];
      const values = ids.flatMap(id => (typeof id === "string" && id ? [names.get(id) ?? id] : []));
      return values.length ? values : [""];
    };
  }
  return row => {
    if (column.type === RELATION_TYPE) {
      const titles = relationTitlesOf(row, column.id)
        .map(s => s.trim())
        .filter(Boolean);
      return titles.length ? titles : [""];
    }
    const raw = row[column.id];
    if (isLookupCell(raw) && raw.values.length) {
      const values =
        raw.displayValues ?? raw.values.map(v => (typeof v === "object" ? "" : String(v ?? "")));
      return values.length ? values : [""];
    }
    if (isFormulaCell(raw)) return [raw.error ? "" : String(raw.value ?? "").trim()];
    if (raw == null || typeof raw !== "object") return [String(raw ?? "").trim()];
    return [plugins.getCellText(raw, column).trim()];
  };
}

export function extractDimensionLabels(
  row: RowData,
  column: ColumnDef,
  plugins: PluginManager,
  bucket: ChartDateBucket,
  labels: DimensionLabels
): string[] {
  return dimensionReader(column, plugins, bucket, labels)(row).map(key => key || labels.empty);
}

export interface ChartBucket {
  key: string;
  label: string;
  value: number;
  rows: RowData[];
  seriesValues: Record<string, number>;
  seriesRows: Record<string, RowData[]>;
}

export interface GroupedChartResult {
  buckets: ChartBucket[];
  series: Array<{ key: string; label: string }>;
  chartRows: Record<string, unknown>[];
  totalValue: number;
  averageValue: number;
  isDateDimension: boolean;
  limitExceeded: boolean;
}

const MAX_CHART_BUCKETS = 200;
const MAX_CHART_SERIES = 20;

function emptyGroupedData(): GroupedChartResult {
  return {
    buckets: [],
    series: [],
    chartRows: [],
    totalValue: 0,
    averageValue: 0,
    isDateDimension: false,
    limitExceeded: false,
  };
}

export function buildGroupedChartData(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  config: ResolvedChartConfig,
  labels: { empty: string; yes: string; no: string; defaultSeries: string }
): GroupedChartResult {
  const dimCol = columns.find(c => c.id === config.dimensionColumnId);
  const valCol = columns.find(c => c.id === config.valueColumnId);
  const splitCol =
    config.splitColumnId && config.splitColumnId !== config.dimensionColumnId
      ? columns.find(c => c.id === config.splitColumnId)
      : undefined;

  if (!dimCol) {
    return emptyGroupedData();
  }

  const readDim = dimensionReader(dimCol, plugins, config.dateBucket, labels);
  const readSplit = splitCol && dimensionReader(splitCol, plugins, config.dateBucket, labels);
  const summary = config.kind === "kpi" || config.kind === "radar";
  const bucketMap = new Map<string, { rows: RowData[]; splitMap: Map<string, RowData[]> }>();
  const seriesOrder = new Set<string>();

  for (const row of rows) {
    const dimLabels = new Set(readDim(row));
    const splitLabels = new Set(readSplit ? readSplit(row) : [labels.defaultSeries]);
    for (const label of splitLabels) seriesOrder.add(label);
    if (!summary && (seriesOrder.size > MAX_CHART_SERIES || dimLabels.size > MAX_CHART_BUCKETS)) {
      return { ...emptyGroupedData(), limitExceeded: true };
    }
    for (const dimLabel of dimLabels) {
      if (!summary && bucketMap.size >= MAX_CHART_BUCKETS && !bucketMap.has(dimLabel)) {
        return { ...emptyGroupedData(), limitExceeded: true };
      }
      let entry = bucketMap.get(dimLabel);
      if (!entry) {
        entry = { rows: [], splitMap: new Map() };
        bucketMap.set(dimLabel, entry);
      }
      entry.rows.push(row);

      for (const sLabel of splitLabels) {
        const list = entry.splitMap.get(sLabel) ?? [];
        list.push(row);
        entry.splitMap.set(sLabel, list);
      }
    }
  }

  const computeRowMetric = (subset: readonly RowData[]): number => {
    if (config.agg === "count" || !valCol) return subset.length;
    const nums = subset
      .map(r => extractNumericValue(r, valCol, plugins))
      .filter((n): n is number => n !== null);
    return aggregateValues(nums, config.agg, subset.length);
  };

  // 单选列保持选项声明顺序用于 "label" 排序
  const optionRank = new Map<string, number>();
  if (dimCol.type === "select" || dimCol.type === "multiSelect") {
    const opts = (dimCol.config as { options?: SelectOption[] } | undefined)?.options ?? [];
    opts.forEach((opt, idx) => optionRank.set(opt.name, idx));
  }

  const seriesKey = (label: string) => `series:${label}`;
  const series = [...seriesOrder].map(label => ({
    key: seriesKey(label),
    label: label || labels.empty,
  }));
  const buckets: ChartBucket[] = [...bucketMap.entries()].map(([label, entry]) => {
    const seriesValues: Record<string, number> = {};
    const seriesRows: Record<string, RowData[]> = {};
    for (const [seriesLabel, subset] of entry.splitMap) {
      const key = seriesKey(seriesLabel);
      seriesValues[key] = computeRowMetric(subset);
      seriesRows[key] = subset;
    }
    return {
      key: label,
      label: label || labels.empty,
      value: computeRowMetric(entry.rows),
      rows: entry.rows,
      seriesValues,
      seriesRows,
    };
  });

  const isDateDimension = isDateColumn(dimCol, plugins);
  const effectiveSort: ChartSortMode =
    isDateDimension && config.sort === "label" ? "label" : config.sort;

  buckets.sort((a, b) => {
    if (a.key === "" && b.key !== "") return 1;
    if (b.key === "" && a.key !== "") return -1;
    if (effectiveSort === "desc") return b.value - a.value;
    if (effectiveSort === "asc") return a.value - b.value;
    if (optionRank.has(a.label) || optionRank.has(b.label)) {
      return (optionRank.get(a.label) ?? Infinity) - (optionRank.get(b.label) ?? Infinity);
    }
    return a.label.localeCompare(b.label, "zh");
  });

  const limitExceeded = buckets.length > MAX_CHART_BUCKETS || series.length > MAX_CHART_SERIES;
  const chartRows = limitExceeded
    ? []
    : buckets.map(bucket => {
        const item: Record<string, unknown> = { __label__: bucket.label, __total__: bucket.value };
        for (const [key, value] of Object.entries(bucket.seriesValues)) {
          item[key] = value;
        }
        return item;
      });

  const totalValue = finiteMetric(buckets.reduce((sum, b) => sum + b.value, 0));
  const averageValue = buckets.length ? finiteMetric(totalValue / buckets.length) : 0;

  return {
    buckets,
    series,
    chartRows,
    totalValue,
    averageValue,
    isDateDimension,
    limitExceeded,
  };
}

export interface ComboChartDataResult {
  buckets: ChartBucket[];
  chartRows: Record<string, unknown>[];
  barLabel: string;
  lineLabel: string;
  limitExceeded: boolean;
}

/** 柱折组合图数据：左轴主指标柱状 + 右轴次级指标（或自动累计曲线） */
export function buildComboChartData(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  config: ResolvedChartConfig,
  labels: { empty: string; yes: string; no: string; defaultSeries: string; cumulative: string }
): ComboChartDataResult {
  const dimCol = columns.find(c => c.id === config.dimensionColumnId);
  const valCol = columns.find(c => c.id === config.valueColumnId);
  const secCol = columns.find(c => c.id === config.secondaryValueColumnId);
  const grouped = buildGroupedChartData(
    rows,
    columns,
    plugins,
    {
      ...config,
      splitColumnId: "",
      sort: dimCol && isDateColumn(dimCol, plugins) ? "label" : config.sort,
    },
    labels
  );

  let cumulative = 0;
  const chartRows = grouped.buckets.map(bucket => {
    cumulative = finiteMetric(cumulative + bucket.value);
    let lineValue = cumulative;
    if (secCol) {
      const nums = bucket.rows
        .map(r => extractNumericValue(r, secCol, plugins))
        .filter((n): n is number => n !== null);
      lineValue = aggregateValues(
        nums,
        config.agg === "count" ? "avg" : config.agg,
        bucket.rows.length
      );
    }
    return {
      __label__: bucket.label,
      __bar__: bucket.value,
      __line__: lineValue,
    };
  });

  return {
    buckets: grouped.buckets,
    chartRows,
    barLabel:
      config.agg === "count" ? labels.defaultSeries : (valCol?.title ?? labels.defaultSeries),
    lineLabel: secCol?.title ?? labels.cumulative,
    limitExceeded: grouped.limitExceeded,
  };
}

export interface ScatterChartDataResult {
  points: Array<{
    id: string;
    label: string;
    x: number;
    y: number;
    size?: number;
    group?: string;
    row: RowData;
  }>;
  xLabel: string;
  yLabel: string;
  sizeLabel?: string;
  meanX: number | null;
  meanY: number | null;
  limitExceeded: boolean;
}

export function buildScatterChartData(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  config: ResolvedChartConfig,
  labels: { empty: string; yes: string; no: string }
): ScatterChartDataResult {
  const nums = numericColumnsOf(columns, plugins);
  const xCol =
    columns.find(c => c.id === config.dimensionColumnId && isNumericColumn(c, plugins)) ?? nums[0];
  const yCol =
    columns.find(c => c.id === config.secondaryValueColumnId && isNumericColumn(c, plugins)) ??
    nums.find(c => c.id !== xCol?.id) ??
    nums[0];
  const sizeCol = config.sizeColumnId ? columns.find(c => c.id === config.sizeColumnId) : undefined;
  const groupCol = config.splitColumnId
    ? columns.find(c => c.id === config.splitColumnId)
    : undefined;
  const primaryCol = columns.find(c => c.isPrimary) ?? columns[0];

  if (!xCol || !yCol) {
    return { points: [], xLabel: "", yLabel: "", meanX: null, meanY: null, limitExceeded: false };
  }

  const points: ScatterChartDataResult["points"] = [];
  const groups = new Set<string>();
  const readGroup = groupCol && dimensionReader(groupCol, plugins, config.dateBucket, labels);
  for (const row of rows) {
    const x = extractNumericValue(row, xCol, plugins);
    const y = extractNumericValue(row, yCol, plugins);
    if (x === null || y === null) continue;
    const size = sizeCol ? (extractNumericValue(row, sizeCol, plugins) ?? undefined) : undefined;
    const group = readGroup ? readGroup(row)[0] || labels.empty : undefined;
    if (group !== undefined) groups.add(group);
    const label = primaryCol ? String(row[primaryCol.id] ?? row.id) : row.id;
    points.push({ id: row.id, label, x, y, size, group, row });
  }

  const meanX = points.length
    ? finiteMetric(points.reduce((sum, p) => sum + p.x, 0) / points.length)
    : null;
  const meanY = points.length
    ? finiteMetric(points.reduce((sum, p) => sum + p.y, 0) / points.length)
    : null;

  return {
    points,
    xLabel: xCol.title,
    yLabel: yCol.title,
    sizeLabel: sizeCol?.title,
    meanX,
    meanY,
    limitExceeded: groups.size > MAX_CHART_SERIES,
  };
}

export interface RadarChartDataResult {
  indicators: Array<{ name: string; max?: number; valueFormatter?: (value: number) => string }>;
  series: Array<{ key: string; label: string; values: number[] }>;
  drillRowsByKey: Map<string, RowData[]>;
  limitExceeded: boolean;
}

/** 雷达图数据：优先用 ≥3 个数值列作维度（按分组对比前 3 组），否则以分组类别作维度 */
export function buildRadarChartData(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  config: ResolvedChartConfig,
  labels: { empty: string; yes: string; no: string; defaultSeries: string; overall: string }
): RadarChartDataResult {
  const nums = numericColumnsOf(columns, plugins);
  const drillRowsByKey = new Map<string, RowData[]>();

  if (nums.length >= 3) {
    const pickedNums = nums.slice(0, 6);
    const dimCol = columns.find(
      c => c.id === config.dimensionColumnId && !isNumericColumn(c, plugins)
    );
    const aggOp = config.agg;

    const groups = new Map<string, RowData[]>();
    if (dimCol) {
      const readGroup = dimensionReader(dimCol, plugins, config.dateBucket, labels);
      for (const row of rows) {
        for (const key of new Set(readGroup(row))) {
          const list = groups.get(key) ?? [];
          list.push(row);
          groups.set(key, list);
        }
      }
    } else {
      groups.set(labels.overall, [...rows]);
    }

    const topGroups = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 3);

    const series = topGroups.map(([name, subset]) => {
      drillRowsByKey.set(name, subset);
      return {
        key: name,
        label: name || labels.empty,
        values: pickedNums.map(col => {
          if (aggOp === "count") return subset.length;
          const vals = subset
            .map(r => extractNumericValue(r, col, plugins))
            .filter((n): n is number => n !== null);
          return aggregateValues(vals, aggOp, subset.length);
        }),
      };
    });

    return {
      indicators: pickedNums.map(col => ({
        name: col.title,
        valueFormatter:
          aggOp === "count"
            ? String
            : (value: number) =>
                plugins.getPlugin(col.type)?.formatScalar?.(value, col) ?? String(value),
      })),
      series,
      drillRowsByKey,
      limitExceeded: false,
    };
  }

  const grouped = buildGroupedChartData(
    rows,
    columns,
    plugins,
    { ...config, splitColumnId: "" },
    labels
  );
  const topBuckets = grouped.buckets.slice(0, 8);
  drillRowsByKey.set(labels.defaultSeries, [
    ...new Map(topBuckets.flatMap(bucket => bucket.rows).map(row => [row.id, row])).values(),
  ]);

  return {
    indicators: topBuckets.map(b => ({ name: b.label })),
    series:
      topBuckets.length >= 3
        ? [
            {
              key: labels.defaultSeries,
              label: labels.defaultSeries,
              values: topBuckets.map(b => b.value),
            },
          ]
        : [],
    drillRowsByKey,
    limitExceeded: false,
  };
}

export interface HeatmapChartDataResult {
  days: Array<{ date: string; value: number }>;
  drillByDate: Map<string, RowData[]>;
  dateColumnTitle: string;
}

export function buildHeatmapChartData(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  config: ResolvedChartConfig
): HeatmapChartDataResult {
  const dates = dateColumnsOf(columns, plugins);
  const dateCol =
    columns.find(c => c.id === config.dimensionColumnId && isDateColumn(c, plugins)) ?? dates[0];
  const valCol = columns.find(c => c.id === config.valueColumnId);
  const drillByDate = new Map<string, RowData[]>();

  if (!dateCol) return { days: [], drillByDate, dateColumnTitle: "" };

  for (const row of rows) {
    const ts = extractDateTimestamp(row, dateCol, plugins);
    if (ts === null) continue;
    const key = formatDateBucket(ts, "day");
    if (!key) continue;
    const list = drillByDate.get(key) ?? [];
    list.push(row);
    drillByDate.set(key, list);
  }

  const days = [...drillByDate.entries()].map(([date, subset]) => {
    if (config.agg === "count" || !valCol) return { date, value: subset.length };
    const nums = subset
      .map(r => extractNumericValue(r, valCol, plugins))
      .filter((n): n is number => n !== null);
    return { date, value: aggregateValues(nums, config.agg, subset.length) };
  });

  return { days, drillByDate, dateColumnTitle: dateCol.title };
}

export interface KpiChartDataResult {
  value: number;
  sparkline: number[];
  breakdown: Array<{ key: string; label: string; value: number; rows: RowData[] }>;
}

export function buildKpiChartData(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  config: ResolvedChartConfig,
  labels: { empty: string; yes: string; no: string; defaultSeries: string }
): KpiChartDataResult {
  const valCol = columns.find(c => c.id === config.valueColumnId);
  const value =
    config.agg === "count" || !valCol
      ? rows.length
      : aggregateValues(
          rows
            .map(r => extractNumericValue(r, valCol, plugins))
            .filter((n): n is number => n !== null),
          config.agg,
          rows.length
        );

  const dates = dateColumnsOf(columns, plugins);
  const sparkline = dates.length
    ? buildGroupedChartData(
        rows,
        columns,
        plugins,
        {
          ...config,
          dimensionColumnId: dates[0].id,
          splitColumnId: "",
          sort: "label",
        },
        labels
      )
        .buckets.filter(b => b.key !== "")
        .slice(-12)
        .map(b => b.value)
    : [];

  const grouped = buildGroupedChartData(
    rows,
    columns,
    plugins,
    { ...config, splitColumnId: "", sort: "desc" },
    labels
  );

  return {
    value,
    sparkline,
    breakdown: grouped.buckets
      .slice(0, 3)
      .map(b => ({ key: b.key, label: b.label, value: b.value, rows: b.rows })),
  };
}
