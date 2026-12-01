import type {
  OperationState,
  PairingState,
  PendingPairing,
  QuotaExceededDetails,
  ShareContentType,
  ShareErrorCode,
  ShareReceipt,
  ShareSourceKind,
  ShareSummary,
  SpaceDevice,
  SpaceState,
  SpaceUsage,
} from "@tau/share-cloudflare/contracts";
import type { PluginRenderContext } from "@tau/plugins/rendering";

export type {
  PendingPairing,
  QuotaExceededDetails,
  ShareContentType,
  ShareReceipt,
  ShareSourceKind,
  ShareSummary,
  SpaceDevice,
  SpaceUsage,
};

/** 本机要分享的文档：文章、卡片或项目文档（本地数字编号，只在当前资料库内有效）。 */
export interface PublicShareTarget {
  kind: ShareSourceKind;
  id: number;
}

export interface PublicShareError {
  code: ShareErrorCode | "NETWORK" | "BAD_RESPONSE" | "LOCAL";
  message: string;
  details?: unknown;
}

/** 分享列表的一行：云端事实 + 本机原文关联。 */
export interface PublicShareRow extends ShareSummary {
  /** 本机找不到原文时为 null；仍可打开、复制、取消，但不能更新。 */
  local: { kind: ShareSourceKind; id: number; title: string; updatedAt: number } | null;
  /** 原文在发布之后有修改。 */
  modified: boolean;
  /** 最近一次发布来自本机。 */
  publishedHere: boolean;
}

export type PublicShareOverviewState =
  /** 已关联空间且列表来自服务端。 */
  | "ready"
  /** 这个资料库来源在服务端还没有分享空间。 */
  | "unlinked"
  /** 资料库已有分享空间，本机尚无授权。 */
  | "needs-pairing"
  /** 已发起关联，等待已授权设备确认。 */
  | "pairing"
  /** 服务端返回本机对该空间的授权已被撤销（GRANT_REVOKED）。 */
  | "revoked"
  /** 连不上服务，显示的是缓存。 */
  | "offline"
  /** 读取失败且没有缓存。 */
  | "error";

export interface PublicSharePairingView {
  pairingId: string;
  code: string;
  expiresAt: number;
}

/** 本机保留的其他资料库来源（如下载覆盖前的库）对应的空间。 */
export interface PublicShareOtherSource {
  sourceId: string;
  spaceId: string;
  libraryName: string;
  shareCount: number | null;
  usedBytes: number | null;
  fetchedAt: number | null;
}

export interface PublicShareOverview {
  sourceId: string;
  libraryName: string;
  /** 当前查看的是否为当前资料库的来源（查看覆盖前的来源时为 false）。 */
  current: boolean;
  state: PublicShareOverviewState;
  spaceId: string | null;
  spaceState: SpaceState | null;
  usage: SpaceUsage | null;
  shares: PublicShareRow[];
  /** 列表的取得时间；offline 时是缓存时间。 */
  fetchedAt: number | null;
  pairing: PublicSharePairingView | null;
  otherSources: PublicShareOtherSource[];
  /** 提交结果未确认的发布。 */
  unconfirmed: PublicShareUnconfirmed[];
  error: PublicShareError | null;
}

export interface PublicShareUnconfirmed {
  operationId: string;
  title: string;
  startedAt: number;
}

/** 文档标题旁的标记，只读本机缓存。 */
export interface PublicShareContentStatus {
  share: Pick<
    ShareSummary,
    "shareId" | "url" | "revision" | "authorState" | "moderation" | "publishedAt"
  > | null;
  modified: boolean;
}

export type ShareResourceState = "upload" | "stored" | "unknown";

export interface ShareResourceView {
  sha256: string;
  label: string;
  size: number;
  mediaType: string;
  /** 正文中引用的次数。 */
  references: number;
  /** 检查前为 unknown；检查后区分待上传与已在空间中。 */
  state: ShareResourceState;
}

export interface ShareUnsupportedView {
  label: string;
  kind: "image" | "video" | "audio" | "file";
  reason: ShareUnsupportedReason;
  size: number | null;
}

export type ShareUnsupportedReason =
  | "video"
  | "audio"
  | "file"
  | "missing"
  | "unreadable"
  | "format"
  | "too-large"
  | "empty"
  | "temporary"
  | "local-server"
  | "outside";

export interface SharePluginView {
  id: string;
  name: string;
  version: string;
  source: "center" | "custom";
  /** 自定义插件上传字节；中心插件为 0（不占空间）。 */
  size: number;
  nodeCount: number;
  /** 中心插件无法按发行核验，只能作为自定义插件上传或不包含。 */
  unresolvedReason?: string;
  included: boolean;
}

export interface ShareExistingView {
  shareId: string;
  url: string;
  revision: number;
  publishedAt: number;
  publishedByDevice: { deviceId: string; name: string };
  moderation: ShareSummary["moderation"];
  exclusiveBytes: number;
}

/** 打开发布面板时的本地检查结果（不访问网络也能得到）。 */
export interface PublicShareReview {
  reviewId: string;
  title: string;
  contentType: ShareContentType;
  libraryName: string;
  resources: ShareResourceView[];
  external: { count: number; hosts: string[] };
  unsupported: ShareUnsupportedView[];
  plugins: SharePluginView[];
  /** 本机缺少渲染支持的节点类型，分享页显示占位。 */
  missingTypes: string[];
  snapshotBytes: number;
  styleBytes: number;
  existing: ShareExistingView | null;
  /** 缓存中的空间用量，可能已过时。 */
  usage: SpaceUsage | null;
  /** 上次发布的资源摘要（本机记录），用于说明本次变化。 */
  previousResources: string[] | null;
}

export interface PublicShareDecisions {
  /** 选择上传构建产物的自定义插件 ID（含无法按中心发行核验的中心插件）。 */
  uploadPlugins: string[];
  /** 无法核验的中心插件改为自定义上传或不包含。 */
  forceCustom: string[];
  /** 用户勾选「不包含这些文件继续发布」。 */
  acceptOmissions: boolean;
}

export type PublicShareCheck =
  | {
      status: "ready";
      checkId: string;
      operationId: string;
      expiresAt: number;
      newBytes: number;
      reservedBytes: number;
      snapshotBytes: number;
      uploadCount: number;
      resources: ShareResourceView[];
      plugins: SharePluginView[];
      usage: SpaceUsage;
      existing: ShareExistingView | null;
      /** 正文与本机上次发布的版本是否不同；本机没有这一修订的发布记录时为 null。 */
      contentChanged: boolean | null;
    }
  | { status: "quota"; details: QuotaExceededDetails }
  | { status: "plugins-unresolved"; plugins: { id: string; version: string; reason: string }[] }
  | { status: "conflict"; existing: ShareExistingView | null }
  | { status: "busy"; publishId: string; operationId: string; expiresAt: number }
  | { status: "needs-pairing" }
  | { status: "disabled"; existing: ShareExistingView | null }
  | { status: "banned" }
  | { status: "error"; error: PublicShareError };

export type PublicSharePhase = "prepare" | "upload" | "verify" | "commit";

export interface PublicShareProgress {
  checkId: string;
  phase: PublicSharePhase;
  uploadedBytes: number;
  totalBytes: number;
  uploadedCount: number;
  totalCount: number;
}

export type PublicSharePublishResult =
  | { status: "published"; receipt: ShareReceipt }
  | { status: "failed"; error: PublicShareError }
  | { status: "stopped" }
  | { status: "unknown"; operationId: string };

export type PublicShareOperationResult =
  | { status: "published"; receipt: ShareReceipt }
  | { status: "pending"; state: OperationState }
  | { status: "failed"; state: OperationState; error: PublicShareError | null }
  | { status: "offline" };

export interface PublicSharePairingStatus {
  state: PairingState;
  spaceId: string | null;
}

export type PublicShareLinkResult =
  | { status: "linked"; spaceId: string; created: boolean }
  | { status: "needs-pairing" };

export interface PublicShareReviewRequest {
  target: PublicShareTarget;
  editorContext: PluginRenderContext;
}
