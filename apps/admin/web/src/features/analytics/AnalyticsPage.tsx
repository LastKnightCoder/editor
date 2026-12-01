import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, RefreshCw } from "lucide-react";
import { Button, Input, Menu, Panel } from "@tau/ui";
import type {
  BreakdownDimension,
  BreakdownRow,
  Overview,
  QueryMeta,
  TrendRow,
} from "@tau/analytics/contracts";
import { api } from "../../api";
import { PageHeader, QueryState, SectionTitle } from "../../components/states";

interface Filters {
  from: string;
  to: string;
  environment: "production" | "development";
}

/** 上海自然日，与统计服务口径一致 */
const shanghaiDay = (time = Date.now()) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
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

function Table({ headings, rows }: { headings: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <p className="text-tau-sm text-ink-3 py-6">所选日期暂无数据。</p>;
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel className="flex min-w-0 flex-col gap-3">
      <SectionTitle>{title}</SectionTitle>
      {children}
    </Panel>
  );
}

function Breakdown({
  title,
  dimension,
  filters,
}: {
  title: string;
  dimension: BreakdownDimension;
  filters: Filters;
}) {
  const query = useAnalytics<BreakdownRow[]>("breakdown", filters, dimension);
  return (
    <Section title={title}>
      <QueryState query={query}>
        <Table
          headings={["分组", "数量"]}
          rows={query.data?.data.map(row => [row.label, row.count.toLocaleString()]) ?? []}
        />
      </QueryState>
    </Section>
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

function VersionsView({ filters }: { filters: Filters }) {
  const summary = useAnalytics<Overview>("overview", filters);
  return (
    <div className="flex flex-col gap-4">
      <QueryState query={summary}>
        <Summary label="上报安装数" value={summary.data?.data.reporting_installations} />
      </QueryState>
      <Breakdown title="应用版本分布" dimension="versions" filters={filters} />
      <p className="text-tau-meta text-ink-3">
        每个安装实例仅取所选日期内最后一次上报的版本。同版本每天首次启动上报，升级后重新上报；不采集启动耗时、使用时长、页面访问或崩溃。
      </p>
    </div>
  );
}

function DownloadsView({ filters }: { filters: Filters }) {
  const summary = useAnalytics<Overview>("overview", filters);
  const trend = useAnalytics<TrendRow[]>("timeseries", filters);
  return (
    <div className="flex flex-col gap-4">
      <QueryState query={summary}>
        <Summary label="下载发起次数" value={summary.data?.data.download_starts} />
      </QueryState>
      <Section title="每日下载">
        <QueryState query={trend}>
          <Table
            headings={["日期", "下载发起"]}
            rows={trend.data?.data.map(row => [row.day, row.download_starts]) ?? []}
          />
        </QueryState>
      </Section>
      <Breakdown title="安装包与渠道" dimension="downloads" filters={filters} />
      <Breakdown title="下载渠道" dimension="channels" filters={filters} />
      <p className="text-tau-meta text-ink-3">
        统计经过官网下载入口的安装包下载发起，按日、安装包和出口摘要近似去重，不代表下载完成或安装成功。自动更新与
        R2 直链不计入；统计故障时仍可下载。
      </p>
    </div>
  );
}

export function AnalyticsPage({ view }: { view: "versions" | "downloads" }) {
  const client = useQueryClient();
  const [filters, setFilters] = useState<Filters>(() => ({
    from: shanghaiDay(Date.now() - 6 * 86400000),
    to: shanghaiDay(),
    environment: "production",
  }));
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
      </div>
      {view === "versions" ? (
        <VersionsView filters={filters} />
      ) : (
        <DownloadsView filters={filters} />
      )}
    </div>
  );
}
