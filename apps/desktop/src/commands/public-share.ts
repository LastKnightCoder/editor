import { invoke } from "@/electron";
import { ensureModule } from "./module-init";
import { bindDatabaseCommands, invokingCommandScope } from "@/services/command-context";
import { getContentPluginPublishContext } from "@/app/plugins/content-plugin-state";
import type {
  PendingPairing,
  PublicShareCheck,
  PublicShareContentStatus,
  PublicShareDecisions,
  PublicShareLinkResult,
  PublicShareOperationResult,
  PublicShareOverview,
  PublicSharePairingStatus,
  PublicSharePairingView,
  PublicSharePublishResult,
  PublicShareReview,
  PublicShareTarget,
  SpaceDevice,
  SpaceUsage,
} from "@/types/public-share";

/**
 * 公开分享命令；经 bindDatabaseCommands 调用时携带发起页面的资料库与连接身份。
 * 身份在同步入口捕获，等待模块就绪后再按原身份发出，切库后的迟到请求不会落到新库。
 */
const call = <T>(channel: string, ...args: unknown[]): Promise<T> => {
  const scope = invokingCommandScope();
  return ensureModule("public-share").then(() =>
    scope
      ? bindDatabaseCommands({ invoke }, scope).invoke<T>(channel, ...args)
      : invoke<T>(channel, ...args)
  );
};

export const getPublicShareOverview = (viewSourceId?: string) =>
  call<PublicShareOverview>("public-share:overview", viewSourceId ?? null);
/** 插件状态未就绪时不带上下文，主进程退回按修改时间判断。 */
const publishContextOrNull = () => {
  try {
    return getContentPluginPublishContext();
  } catch {
    return null;
  }
};

export const getPublicShareContentStatus = (target: PublicShareTarget) =>
  call<PublicShareContentStatus>("public-share:content-status", target, publishContextOrNull());
export const linkPublicShareSpace = () => call<PublicShareLinkResult>("public-share:link");
export const startPublicSharePairing = () =>
  call<PublicSharePairingView>("public-share:pairing:start");
export const getPublicSharePairingStatus = (pairingId: string) =>
  call<PublicSharePairingStatus>("public-share:pairing:status", pairingId);
export const cancelPublicSharePairing = () => call<void>("public-share:pairing:cancel");
export const getPublicSharePendingPairings = (spaceId: string) =>
  call<PendingPairing[]>("public-share:pairing:pending", spaceId);
export const decidePublicSharePairing = (
  spaceId: string,
  pairingId: string,
  approve: boolean,
  code: string
) => call<unknown>("public-share:pairing:decide", spaceId, pairingId, approve, code);
export const getPublicShareDevices = (spaceId: string) =>
  call<SpaceDevice[]>("public-share:devices", spaceId);
export const revokePublicShareDevice = (spaceId: string, deviceId: string) =>
  call<SpaceDevice[]>("public-share:devices:revoke", spaceId, deviceId);
export const mergePublicShareSpace = (sourceSpaceId: string) =>
  call<{ spaceId: string; usage: SpaceUsage }>("public-share:merge", sourceSpaceId);
export const cancelPublicShare = (
  viewSourceId: string,
  shareId: string,
  observedRevision: number
) =>
  call<{ shareId: string; usage: SpaceUsage }>(
    "public-share:cancel",
    viewSourceId,
    shareId,
    observedRevision
  );
export const reviewPublicShare = (target: PublicShareTarget) =>
  call<PublicShareReview>("public-share:review", target, getContentPluginPublishContext());
export const checkPublicShare = (reviewId: string, decisions: PublicShareDecisions) =>
  call<PublicShareCheck>("public-share:check", reviewId, decisions);
export const discardPublicShareCheck = (checkId: string) =>
  call<void>("public-share:discard", checkId);
export const publishPublicShare = (checkId: string) =>
  call<PublicSharePublishResult>("public-share:publish", checkId);
export const stopPublicShare = (checkId: string) => call<void>("public-share:stop", checkId);
export const stopStalePublicShare = (publishId: string) =>
  call<unknown>("public-share:stop-stale", publishId);
export const queryPublicShareOperation = (operationId: string) =>
  call<PublicShareOperationResult>("public-share:operation", operationId);
