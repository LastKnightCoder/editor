import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { BarChart3, ChevronDown, RefreshCw, Table2 } from "lucide-react";
import { Button, Input, Menu, Panel, Segmented } from "@tau/ui";
import { BarChart, ChartFrame, DonutChart, LineChart } from "@tau/ui/charts";
import type {
  BreakdownDimension,
  BreakdownRow,
  Overview,
  QueryMeta,
  TrendRow,
} from "@tau/analytics/contracts";
import { api, errorMessage } from "../../api";
import { PageHeader, QueryState } from "../../components/states";
import {
  collapseBreakdown,
  DATE_PRESETS,
  formatCount,
  formatPercent,
  horizontalBarHeight,
  matchDatePreset,
  presetRange,
  shanghaiDay,
  toTrendPoints,
} from "./chartData";

interface Filters {
  from: string;
  to: string;
  environment: "production" | "development";
}

type DisplayMode = "chart" | "table";
type TrendMetric = "reporting_installations" | "download_starts";

const ENVIRONMENTS: Record<Filters["environment"], string> = {
  production: "正式",
  development: "开发",
};

function useAnalytics<T>(endpoint: string, filters: Filters, dimension?: BreakdownDimension) {
  return useQuery({
    queryKey: ["analytics", endpoint, filters, dimension],
    queryFn: () => api.get<T, QueryMeta>(`/v1/analytics/${endpoint}`, { ...filters, dimension }),
  });
}

function DataTable({ headings, rows }: { headings: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="text-tau-body w-full text-left tabular-nums">
        <thead>
          <tr className="border-line-1 border-b">
            {headings.map(heading => (
              <th
                key={heading}
                className="text-tau-sm text-ink-3 px-3 py-2 font-medium whitespace-nowrap"
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-line-1 border-b last:border-b-0">
              {row.map((cell, column) => (
                <td key={column} className="max-w-[28rem] px-3 py-2.5 align-top break-words">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 统一面板壳：保留失败态与重试，不把请求错误误显示为空或零。 */
function DataPanel({
  title,
  subtitle,
  query,
  empty,
  exportable = false,
  exportFilename,
  children,
}: {
  title: string;
  subtitle?: string;
  query: UseQueryResult<unknown>;
  empty: boolean;
  exportable?: boolean;
  exportFilename?: string;
  children: ReactNode;
}) {
  const isError = query.isError;
  return (
    <Panel className="min-w-0">
      <ChartFrame
        bare
        title={title}
        subtitle={subtitle}
        loading={query.isPending}
        empty={!isError && empty}
        emptyTitle="所选日期暂无数据"
        emptyHint={null}
        exportable={exportable && !isError}
        exportFilename={exportFilename}
      >
        {isError ? (
          <div role="alert" className="text-tau-sm text-danger flex items-center gap-3 py-4">
            <span>{errorMessage(query.error)}</span>
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              重试
            </Button>
          </div>
        ) : (
          children
        )}
      </ChartFrame>
    </Panel>
  );
}

function TrendSection({
  title,
  subtitle,
  seriesLabel,
  metricKey,
  mode,
  filters,
  exportPrefix,
}: {
  title: string;
  subtitle: string;
  seriesLabel: string;
  metricKey: TrendMetric;
  mode: DisplayMode;
  filters: Filters;
  exportPrefix: string;
}) {
  const query = useAnalytics<TrendRow[]>("timeseries", filters);
  const rawRows = query.data?.data;
  const rows = rawRows ?? [];
  const points = useMemo(() => toTrendPoints(rawRows ?? []), [rawRows]);
  const allZero = points.length === 0 || points.every(row => row[metricKey] === 0);
  const series = useMemo(() => [{ key: metricKey, label: seriesLabel }], [metricKey, seriesLabel]);

  return (
    <DataPanel
      title={title}
      subtitle={subtitle}
      query={query}
      empty={mode === "chart" ? allZero : rows.length === 0}
      exportable={mode === "chart"}
      exportFilename={`${exportPrefix}-${filters.from}-${filters.to}`}
    >
      {mode === "chart" ? (
        points.length === 1 ? (
          <BarChart
            data={points}
            xKey="axisLabel"
            series={series}
            height={260}
            showValues
            valueFormatter={formatCount}
            ariaLabel={title}
          />
        ) : (
          <LineChart
            data={points}
            xKey="axisLabel"
            series={series}
            area
            smooth
            height={260}
            valueFormatter={formatCount}
            ariaLabel={title}
          />
        )
      ) : (
        <DataTable
          headings={["日期", seriesLabel]}
          rows={rows.map(row => [row.day, row[metricKey].toLocaleString()])}
        />
      )}
    </DataPanel>
  );
}

function BreakdownBarSection({
  title,
  subtitle,
  seriesLabel,
  query,
  exportFilename,
}: {
  title: string;
  subtitle: string;
  seriesLabel: string;
  query: UseQueryResult<{ data: BreakdownRow[] }>;
  exportFilename: string;
}) {
  const rawRows = query.data?.data;
  const { items, collapsedCount } = useMemo(() => collapseBreakdown(rawRows ?? []), [rawRows]);
  const series = useMemo(() => [{ key: "count", label: seriesLabel }], [seriesLabel]);
  const resolvedSubtitle =
    collapsedCount > 0 ? `${subtitle} · 其余 ${collapsedCount} 项合并为「其他」` : subtitle;

  return (
    <DataPanel
      title={title}
      subtitle={resolvedSubtitle}
      query={query}
      empty={items.length === 0}
      exportable
      exportFilename={exportFilename}
    >
      <BarChart
        data={items}
        xKey="label"
        series={series}
        orientation="horizontal"
        showValues
        height={horizontalBarHeight(items.length)}
        valueFormatter={formatCount}
        ariaLabel={title}
      />
    </DataPanel>
  );
}

function BreakdownDonutSection({
  title,
  subtitle,
  centerLabel,
  query,
  exportFilename,
}: {
  title: string;
  subtitle?: string;
  centerLabel: string;
  query: UseQueryResult<{ data: BreakdownRow[] }>;
  exportFilename: string;
}) {
  const rawRows = query.data?.data;
  const slices = useMemo(
    () =>
      (rawRows ?? [])
        .filter(row => row.count > 0)
        .map(row => ({ id: row.key, name: row.label, value: row.count })),
    [rawRows]
  );

  return (
    <DataPanel
      title={title}
      subtitle={subtitle}
      query={query}
      empty={slices.length === 0}
      exportable
      exportFilename={exportFilename}
    >
      <DonutChart
        data={slices}
        maxSlices={7}
        height={280}
        centerLabel={centerLabel}
        valueFormatter={formatCount}
        ariaLabel={title}
      />
    </DataPanel>
  );
}

function BreakdownTableSection({
  title,
  groupHeading,
  valueHeading,
  query,
}: {
  title: string;
  groupHeading: string;
  valueHeading: string;
  query: UseQueryResult<{ data: BreakdownRow[] }>;
}) {
  const rows = query.data?.data ?? [];
  const total = rows.reduce((sum, row) => sum + row.count, 0);

  return (
    <DataPanel title={title} query={query} empty={rows.length === 0}>
      <DataTable
        headings={[groupHeading, valueHeading, "占比"]}
        rows={rows.map(row => [
          row.label,
          row.count.toLocaleString(),
          formatPercent(row.count, total),
        ])}
      />
    </DataPanel>
  );
}

/** 汇总以一行文字给出，后台不做大数字仪表盘 */
function Summary({ label, value }: { label: string; value: number | undefined }) {
  return (
    <p className="text-tau-body text-ink-2">
      {label}
      <span className="text-ink-1 ml-2 font-semibold tabular-nums">
        {value?.toLocaleString() ?? "—"}
      </span>
    </p>
  );
}

function VersionsView({ filters, mode }: { filters: Filters; mode: DisplayMode }) {
  const summary = useAnalytics<Overview>("overview", filters);
  const versions = useAnalytics<BreakdownRow[]>("breakdown", filters, "versions");

  return (
    <div className="flex flex-col gap-4">
      <QueryState query={summary}>
        <Summary label="上报安装数" value={summary.data?.data.reporting_installations} />
      </QueryState>
      <TrendSection
        title="每日上报安装"
        subtitle="每日至少上报过一次的安装实例数"
        seriesLabel="上报安装数"
        metricKey="reporting_installations"
        mode={mode}
        filters={filters}
        exportPrefix="tau-versions-trend"
      />
      {mode === "chart" ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <BreakdownBarSection
            title="应用版本分布"
            subtitle="按所选日期内各版本最新上报安装数排序"
            seriesLabel="安装数"
            query={versions}
            exportFilename={`tau-versions-bar-${filters.from}-${filters.to}`}
          />
          <BreakdownDonutSection
            title="版本占比"
            subtitle="超过 7 个版本时其余合并为「其他」"
            centerLabel="上报安装"
            query={versions}
            exportFilename={`tau-versions-share-${filters.from}-${filters.to}`}
          />
        </div>
      ) : (
        <BreakdownTableSection
          title="应用版本分布"
          groupHeading="版本"
          valueHeading="安装数"
          query={versions}
        />
      )}
      <p className="text-tau-meta text-ink-3">
        每个安装实例仅取所选日期内最后一次上报的版本。同版本每天首次启动上报，升级后重新上报；不采集启动耗时、使用时长、页面访问或崩溃。
      </p>
    </div>
  );
}

function DownloadsView({ filters, mode }: { filters: Filters; mode: DisplayMode }) {
  const summary = useAnalytics<Overview>("overview", filters);
  const downloads = useAnalytics<BreakdownRow[]>("breakdown", filters, "downloads");
  const channels = useAnalytics<BreakdownRow[]>("breakdown", filters, "channels");

  return (
    <div className="flex flex-col gap-4">
      <QueryState query={summary}>
        <Summary label="下载发起次数" value={summary.data?.data.download_starts} />
      </QueryState>
      <TrendSection
        title="每日下载"
        subtitle="每日经过官网入口发起的安装包下载次数"
        seriesLabel="下载发起"
        metricKey="download_starts"
        mode={mode}
        filters={filters}
        exportPrefix="tau-downloads-trend"
      />
      {mode === "chart" ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <BreakdownBarSection
            title="安装包与渠道"
            subtitle="按安装包与来源渠道统计下载发起次数"
            seriesLabel="下载发起"
            query={downloads}
            exportFilename={`tau-downloads-artifacts-${filters.from}-${filters.to}`}
          />
          <BreakdownDonutSection
            title="下载渠道占比"
            subtitle="按来源渠道统计下载占比"
            centerLabel="下载发起"
            query={channels}
            exportFilename={`tau-downloads-channels-${filters.from}-${filters.to}`}
          />
        </div>
      ) : (
        <>
          <BreakdownTableSection
            title="安装包与渠道"
            groupHeading="分组"
            valueHeading="数量"
            query={downloads}
          />
          <BreakdownTableSection
            title="下载渠道"
            groupHeading="渠道"
            valueHeading="数量"
            query={channels}
          />
        </>
      )}
      <p className="text-tau-meta text-ink-3">
        统计经过官网下载入口的安装包下载发起，按日、安装包和出口摘要近似去重，不代表下载完成或安装成功。自动更新与
        R2 直链不计入；统计故障时仍可下载。
      </p>
    </div>
  );
}

export function AnalyticsPage({ view }: { view: "versions" | "downloads" }) {
  const client = useQueryClient();
  const [mode, setMode] = useState<DisplayMode>("chart");
  const [filters, setFilters] = useState<Filters>(() => ({
    ...presetRange(7),
    environment: "production",
  }));
  const activePreset = matchDatePreset(filters.from, filters.to);

  return (
    <div>
      <PageHeader
        title={view === "versions" ? "应用版本" : "下载统计"}
        meta="产品 tau-desktop · 上海自然日 · 指标版本 2"
        actions={
          <Button
            icon={RefreshCw}
            onClick={() => void client.invalidateQueries({ queryKey: ["analytics"] })}
          >
            刷新
          </Button>
        }
      />
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Segmented
          label="快捷时间范围"
          size="md"
          value={activePreset}
          onValueChange={preset => {
            const matched = DATE_PRESETS.find(item => item.key === preset);
            if (matched) setFilters({ ...filters, ...presetRange(matched.days) });
          }}
        >
          {DATE_PRESETS.map(preset => (
            <Segmented.Item key={preset.key} value={preset.key} label={preset.label} />
          ))}
        </Segmented>
        <label className="flex flex-col gap-1">
          <span className="text-tau-meta text-ink-3">开始日期</span>
          <Input
            type="date"
            value={filters.from}
            max={filters.to}
            onChange={event => setFilters({ ...filters, from: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-tau-meta text-ink-3">结束日期</span>
          <Input
            type="date"
            value={filters.to}
            min={filters.from}
            max={shanghaiDay()}
            onChange={event => setFilters({ ...filters, to: event.target.value })}
          />
        </label>
        <Menu
          trigger={
            <Button>
              环境：{ENVIRONMENTS[filters.environment]}
              <ChevronDown size={13} className="text-ink-3" />
            </Button>
          }
        >
          <Menu.RadioGroup
            value={filters.environment}
            onValueChange={environment =>
              setFilters({ ...filters, environment: environment as Filters["environment"] })
            }
          >
            {Object.entries(ENVIRONMENTS).map(([value, label]) => (
              <Menu.RadioItem key={value} value={value}>
                {label}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu>
        <Segmented
          label="展示方式"
          size="md"
          value={mode}
          onValueChange={setMode}
          className="ml-auto"
        >
          <Segmented.Item value="chart" label="图表" icon={BarChart3} />
          <Segmented.Item value="table" label="表格" icon={Table2} />
        </Segmented>
      </div>
      {view === "versions" ? (
        <VersionsView filters={filters} mode={mode} />
      ) : (
        <DownloadsView filters={filters} mode={mode} />
      )}
    </div>
  );
}
