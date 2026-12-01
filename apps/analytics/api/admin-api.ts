import { WorkerEntrypoint } from "cloudflare:workers";
import type {
  AdminActor,
  AnalyticsAdminApi,
  AnalyticsQuery,
  BreakdownDimension,
} from "../contracts";
import type { Env } from "./platform";
import { adminQuery, breakdown, overview, timeseries } from "./queries";

/** 统计查询的管理接口，只经统一管理后台的服务绑定可达；调用方已核验管理员身份。 */
export class AdminApi extends WorkerEntrypoint<Env> implements AnalyticsAdminApi {
  overview(_actor: AdminActor, query: AnalyticsQuery) {
    return adminQuery(query, meta => overview(this.env, meta));
  }
  timeseries(_actor: AdminActor, query: AnalyticsQuery) {
    return adminQuery(query, meta => timeseries(this.env, meta));
  }
  breakdown(_actor: AdminActor, query: AnalyticsQuery & { dimension: BreakdownDimension }) {
    return adminQuery(query, meta => breakdown(this.env, meta, String(query?.dimension)));
  }
}
