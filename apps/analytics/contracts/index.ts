export const REPORT_TTL_MS = 7 * 86400000;

export interface VersionObservation {
  app_version: string;
  reported_at: string;
}

export interface VersionReport extends VersionObservation {
  schema_version: 1;
  product: "tau-desktop";
  environment: "production" | "development";
  installation_id: string;
}

export interface QueryMeta {
  timezone: "Asia/Shanghai";
  metric_version: 2;
  from: string;
  to: string;
  product: string;
  environment: string;
  aggregate_retention_days: 400;
}

export interface Overview {
  reporting_installations: number;
  download_starts: number;
}

export interface TrendRow {
  day: string;
  reporting_installations: number;
  download_starts: number;
}

export interface BreakdownRow {
  key: string;
  label: string;
  count: number;
}

// ── 管理接口（WorkerEntrypoint `AdminApi`，只经统一管理后台的服务绑定调用，无公网路由） ──

/** 统一管理后台核身后传入的管理员；本服务信任服务绑定来源。 */
export interface AdminActor {
  githubId: string;
  login: string;
}

/** 统一筛选：上海自然日 from/to（含两端，最多90天，默认最近7天）。 */
export interface AnalyticsQuery {
  from?: string;
  to?: string;
  product?: string;
  environment?: string;
}

export type BreakdownDimension = "versions" | "downloads" | "channels";

export type AdminResult<T> =
  | { data: T; meta: QueryMeta }
  | { error: { status: number; code: string; message: string } };

export interface AnalyticsAdminApi {
  overview(actor: AdminActor, query: AnalyticsQuery): Promise<AdminResult<Overview>>;
  timeseries(actor: AdminActor, query: AnalyticsQuery): Promise<AdminResult<TrendRow[]>>;
  breakdown(
    actor: AdminActor,
    query: AnalyticsQuery & { dimension: BreakdownDimension }
  ): Promise<AdminResult<BreakdownRow[]>>;
}
