import { WorkerEntrypoint } from "cloudflare:workers";
import {
  SHARE_ADMIN_ERROR_NAME,
  type AdminActor,
  type AdminShareFilter,
  type ShareAdminApi,
} from "../contracts";
import { adminApi } from "./admin";
import { HttpError, type Env } from "./platform";

/** HttpError 转为可经 RPC 序列化的 ShareAdminError（name/message/code/details 均为普通值）。 */
function toAdminError(error: unknown): unknown {
  if (!(error instanceof HttpError)) return error;
  const result = new Error(error.message);
  result.name = SHARE_ADMIN_ERROR_NAME;
  const details =
    error.details === undefined ? undefined : JSON.parse(JSON.stringify(error.details));
  return Object.assign(result, { code: error.code, ...(details === undefined ? {} : { details }) });
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toAdminError(error);
  }
}

/** 运营接口：只经服务绑定（统一管理后台）调用，fetch 路由不暴露这些能力。 */
export class AdminApi extends WorkerEntrypoint<Env> implements ShareAdminApi {
  private get api() {
    return adminApi(this.env);
  }
  listShares(actor: AdminActor, filter: AdminShareFilter) {
    return guarded(() => this.api.listShares(actor, filter));
  }
  getShare(actor: AdminActor, shareId: string) {
    return guarded(() => this.api.getShare(actor, shareId));
  }
  disableShare(actor: AdminActor, input: Parameters<ShareAdminApi["disableShare"]>[1]) {
    return guarded(() => this.api.disableShare(actor, input));
  }
  restoreShare(actor: AdminActor, input: Parameters<ShareAdminApi["restoreShare"]>[1]) {
    return guarded(() => this.api.restoreShare(actor, input));
  }
  listReports(actor: AdminActor, input: Parameters<ShareAdminApi["listReports"]>[1]) {
    return guarded(() => this.api.listReports(actor, input));
  }
  dismissReports(actor: AdminActor, input: Parameters<ShareAdminApi["dismissReports"]>[1]) {
    return guarded(() => this.api.dismissReports(actor, input));
  }
  getSpace(actor: AdminActor, spaceId: string) {
    return guarded(() => this.api.getSpace(actor, spaceId));
  }
  banSpace(actor: AdminActor, input: Parameters<ShareAdminApi["banSpace"]>[1]) {
    return guarded(() => this.api.banSpace(actor, input));
  }
  unbanSpace(actor: AdminActor, input: Parameters<ShareAdminApi["unbanSpace"]>[1]) {
    return guarded(() => this.api.unbanSpace(actor, input));
  }
  listAudit(actor: AdminActor, input: Parameters<ShareAdminApi["listAudit"]>[1]) {
    return guarded(() => this.api.listAudit(actor, input));
  }
  getLimits(actor: AdminActor) {
    return guarded(() => this.api.getLimits(actor));
  }
  setUploadsPaused(actor: AdminActor, input: Parameters<ShareAdminApi["setUploadsPaused"]>[1]) {
    return guarded(() => this.api.setUploadsPaused(actor, input));
  }
}
