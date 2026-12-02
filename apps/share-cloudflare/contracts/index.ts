/**
 * 公开分享服务协议：桌面客户端、公开阅读页与统一管理后台共用。
 * 公开 API 前缀 `/api/v1`，设备请求头 `Authorization: Bearer <deviceId>:<secret>`。
 * 空间相关接口：空间不存在或设备从未获授权返回 404 NOT_FOUND，授权被撤销返回 403 GRANT_REVOKED。
 * 响应统一为 `{ data: T }` 或 `{ error: { code, message, details? } }`。
 */

export const SHARE_PROTOCOL_VERSION = 1;

/** 正文快照内引用平台托管资源的占位地址；读取正文时由服务端替换为带分享上下文的受控地址。 */
export const SHARE_RESOURCE_SCHEME = "tau-share-resource://";

export const SHARE_LIMITS = {
  spaceQuotaBytes: 10_000_000,
  imageMaxBytes: 2_000_000,
  publishMaxNewBytes: 5_000_000,
  snapshotMaxBytes: 1_000_000,
  updateBufferBytes: 2_000_000,
  concurrentPublishesPerSpace: 1,
  publishTtlMs: 30 * 60_000,
  stagingTtlMs: 60 * 60_000,
  previousRevisionRetentionMs: 24 * 3_600_000,
  unreferencedGraceMs: 24 * 3_600_000,
  reviewRetentionMs: 90 * 24 * 3_600_000,
  pairingTtlMs: 10 * 60_000,
  statusCacheSeconds: 60,
  newSpacesPerDevicePerDay: 3,
} as const;

/** 平台托管的资源媒体类型；其他类型提示用户自行上传并替换公开链接。 */
export const SHARE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
] as const;
export type ShareImageType = (typeof SHARE_IMAGE_TYPES)[number];

export type ShareContentType = "doc" | "article" | "card";
export type ShareSourceKind = "project-item" | "article" | "card";

export type ShareErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  /** 设备曾获该空间授权但已被撤销（403）；从未授权或空间不存在仍为 404 NOT_FOUND。 */
  | "GRANT_REVOKED"
  | "SPACE_REQUIRES_PAIRING"
  | "SPACE_BANNED"
  | "SHARE_CANCELLED"
  | "SHARE_DISABLED"
  | "REVISION_CONFLICT"
  | "PUBLISH_IN_PROGRESS"
  | "PUBLISH_EXPIRED"
  | "QUOTA_EXCEEDED"
  | "LIMIT_EXCEEDED"
  | "DIGEST_MISMATCH"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PLUGIN_NOT_DISTRIBUTABLE"
  | "UPLOADS_PAUSED"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE";

export interface ShareErrorBody {
  error: { code: ShareErrorCode; message: string; details?: unknown };
}

// ── 设备与空间 ──

/** POST /api/v1/devices（无需授权） */
export interface RegisterDeviceRequest {
  name: string;
}
export interface RegisterDeviceResponse {
  deviceId: string;
  /** 只返回一次，服务端仅保存哈希。 */
  secret: string;
}

/**
 * POST /api/v1/spaces/claim
 * 资料库来源首次出现时创建空间并授权当前设备（sourceId 唯一，并发首次发布落到同一空间）；
 * 已有空间且当前设备未授权时返回 409 SPACE_REQUIRES_PAIRING，details 为 { spaceId }。
 */
export interface ClaimSpaceRequest {
  sourceId: string;
}
export interface ClaimSpaceResponse {
  spaceId: string;
  created: boolean;
}

/**
 * GET /api/v1/spaces/lookup?sourceId=<uuid>（需设备授权，不需空间授权）
 * 只读：查询资料库来源对应的空间与当前设备是否已授权；不创建空间、不消耗每日新建额度。
 * 来源尚无空间时 spaceId 为 null；授权已撤销时 granted 为 false。
 */
export interface LookupSpaceResponse {
  spaceId: string | null;
  granted: boolean;
}

export interface SpaceUsage {
  quotaBytes: number;
  /** 已提交且仍被引用的去重字节。 */
  usedBytes: number;
  /** 进行中发布的预占字节。 */
  reservedBytes: number;
  /** 引用已解除、尚未物理回收的字节。 */
  reclaimingBytes: number;
  breakdown: { snapshots: number; images: number; customPlugins: number };
  overQuota: boolean;
}

export type SpaceState = "active" | "banned";

/** GET /api/v1/spaces/:spaceId */
export interface SpaceInfo {
  spaceId: string;
  sourceIds: string[];
  state: SpaceState;
  usage: SpaceUsage;
}

/** POST /api/v1/pairings（新设备发起，需设备授权但不需空间授权） */
export interface CreatePairingRequest {
  sourceId: string;
}
export interface CreatePairingResponse {
  pairingId: string;
  /** 6 位数字配对码，展示给用户核对。 */
  code: string;
  expiresAt: number;
}
export type PairingState = "pending" | "approved" | "rejected" | "expired";
/** GET /api/v1/pairings/:pairingId（发起设备轮询） */
export interface PairingStatus {
  pairingId: string;
  state: PairingState;
  spaceId?: string;
}
/** GET /api/v1/spaces/:spaceId/pairings（已授权设备查看待确认请求） */
export interface PendingPairing {
  pairingId: string;
  deviceName: string;
  code: string;
  createdAt: number;
  expiresAt: number;
}
/** POST /api/v1/spaces/:spaceId/pairings/:pairingId/approve | reject，approve 需回传配对码 */
export interface ApprovePairingRequest {
  code: string;
}

/** GET /api/v1/spaces/:spaceId/devices；DELETE /api/v1/spaces/:spaceId/devices/:deviceId 撤销授权 */
export interface SpaceDevice {
  deviceId: string;
  name: string;
  grantedAt: number;
  lastUsedAt: number | null;
  current: boolean;
}

/**
 * POST /api/v1/spaces/merge
 * 当前设备须同时被两个空间授权；合并后 source 空间的分享、资源与授权并入 target，链接不变。
 */
export interface MergeSpacesRequest {
  operationId: string;
  sourceSpaceId: string;
  targetSpaceId: string;
}
export interface MergeSpacesResponse {
  spaceId: string;
  usage: SpaceUsage;
}

// ── 分享列表 ──

export type AuthorState = "active" | "cancelled";
export type ModerationState = "allowed" | "disabled";

export interface ShareSource {
  kind: ShareSourceKind;
  /** 资料库来源 UUID（library_identity.source_id）。 */
  sourceId: string;
  /** 稳定实体 UUID（entity_identities.entity_id）。 */
  entityId: string;
}

export interface ShareSummary {
  shareId: string;
  url: string;
  contentType: ShareContentType;
  title: string;
  source: ShareSource;
  revision: number;
  authorState: AuthorState;
  moderation: { state: ModerationState; reason: string | null; at: number | null };
  /** 作者取消后回收未完成时为 true。 */
  reclaiming: boolean;
  createdAt: number;
  publishedAt: number;
  publishedByDevice: { deviceId: string; name: string };
  /** 只被这篇使用的字节；与其他分享共用的资源不计入。 */
  exclusiveBytes: number;
  sharedResourceCount: number;
}

/** GET /api/v1/spaces/:spaceId/shares?cursor= */
export interface ListSharesResponse {
  shares: ShareSummary[];
  usage: SpaceUsage;
  nextCursor: string | null;
}

// ── 发布 ──

export interface ResourceDeclaration {
  sha256: string;
  size: number;
  /** text/css 仅用于 ShareSnapshot.contentStyles 引用的正文伴生样式，计入正文用量。 */
  mediaType: ShareImageType | typeof SHARE_STYLE_TYPE;
}
export const SHARE_STYLE_TYPE = "text/css";

export type PluginDeclaration =
  | {
      source: "center";
      id: string;
      version: string;
      /** 本机安装的 main.js 实际字节摘要；服务端解包中心发行后比对。 */
      mainSha256: string;
      stylesSha256?: string;
      nodeTypes: string[];
    }
  | {
      source: "custom";
      id: string;
      version: string;
      /** 公开渲染所需的构建文件（相对路径），作为对象上传并计量。 */
      files: { path: string; sha256: string; size: number; mediaType: string }[];
      entry: string;
      styles?: string;
      nodeTypes: string[];
      /** 原始 manifest，供阅读页校验渲染协议。 */
      manifest: unknown;
    };

/**
 * POST /api/v1/spaces/:spaceId/publishes（准备）
 * shareId 为空表示首次发布；同一 source 已有分享时服务端返回 REVISION_CONFLICT 并在 details 给出 shareId。
 * baseRevision 为客户端观察到的修订，首次发布为 null。
 */
export interface PreparePublishRequest {
  operationId: string;
  shareId: string | null;
  baseRevision: number | null;
  source: ShareSource;
  contentType: ShareContentType;
  title: string;
  snapshot: { sha256: string; size: number };
  resources: ResourceDeclaration[];
  plugins: PluginDeclaration[];
}
export interface PreparePublishResponse {
  publishId: string;
  /** 需要上传的对象摘要（快照、资源、自定义插件文件中服务端尚不存在的）。 */
  missing: string[];
  reservedBytes: number;
  expiresAt: number;
  /** 中心插件中无法按发行核验的项（客户端应改为自定义上传或占位）。 */
  unresolvedPlugins: { id: string; version: string; reason: string }[];
  usage: SpaceUsage;
}
/** QUOTA_EXCEEDED 的 details。 */
export interface QuotaExceededDetails {
  requiredBytes: number;
  availableBytes: number;
  usage: SpaceUsage;
}

/** PUT /api/v1/publishes/:publishId/objects/:sha256，请求体为原始字节，Content-Type 为媒体类型 */
export interface UploadObjectResponse {
  sha256: string;
  size: number;
}

/** POST /api/v1/publishes/:publishId/commit；DELETE /api/v1/publishes/:publishId 为用户停止 */
export interface ShareReceipt {
  operationId: string;
  shareId: string;
  url: string;
  revision: number;
  publishedAt: number;
  usage: SpaceUsage;
}

export type OperationState = "pending" | "committed" | "failed" | "expired" | "cancelled";
/** GET /api/v1/operations/:operationId：断网后确认未知结果 */
export interface OperationStatus {
  operationId: string;
  state: OperationState;
  receipt?: ShareReceipt;
  error?: { code: ShareErrorCode; message: string };
}

/** POST /api/v1/spaces/:spaceId/shares/:shareId/cancel */
export interface CancelShareRequest {
  observedRevision: number;
}

// ── 正文快照（客户端上传、阅读页读取） ──

/**
 * 作者选择不随分享发布的块在快照正文中替换为此节点：
 * `{ type: SHARE_OMITTED_NODE_TYPE, kind, label, children: [{ text: "" }] }`，阅读页显示「<label> 未随分享发布」。
 */
export const SHARE_OMITTED_NODE_TYPE = "tau-share-omitted";
export interface ShareOmittedNode {
  type: typeof SHARE_OMITTED_NODE_TYPE;
  kind: "plugin" | "media";
  label: string;
  children: [{ text: "" }];
}

/**
 * 自定义插件文件集合摘要的规范输入：按 path 升序，每行 `path\tsha256\n`；
 * LockedPlugin.filesSha256 为其 UTF-8 字节的 SHA-256（十六进制小写）。
 */
export function customPluginFilesCanonical(
  files: readonly { path: string; sha256: string }[]
): string {
  return [...files]
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
    .map(file => `${file.path}\t${file.sha256}\n`)
    .join("");
}

/** PUBLISH_IN_PROGRESS 的 details：客户端可据此停止遗留任务。 */
export interface PublishInProgressDetails {
  publishId: string;
  operationId: string;
  expiresAt: number;
}

export type LockedPlugin =
  | { source: "center"; id: string; version: string; mainSha256: string }
  | { source: "custom"; id: string; version: string; filesSha256: string };

/**
 * 客户端上传的不可变快照。content 中的平台托管资源以 SHARE_RESOURCE_SCHEME + sha256 引用。
 * 插件渲染描述由服务端在读取时根据 plugins 锁定生成，客户端不提供可执行地址。
 */
export interface ShareSnapshot {
  version: typeof SHARE_PROTOCOL_VERSION;
  contentType: ShareContentType;
  title: string;
  /** Slate Descendant[] */
  content: unknown[];
  plugins: LockedPlugin[];
  /** 正文伴生 CSS（如 custom-block 生成的样式），以资源摘要引用。 */
  contentStyles: { sha256: string }[];
  /** 作者选择不随分享发布的块，阅读页显示占位。 */
  omitted: { kind: "plugin" | "media"; label: string }[];
  createdAt: number;
}

// ── 公开读取（share.taunote.app） ──

/** GET /api/v1/public/shares/:shareId → PublishedData（@tau/plugins/publish-data），资源与插件地址已替换为受控入口 */
/**
 * 插件文件：GET /api/v1/public/shares/:shareId/p/center/:id/:version/:mainSha256/<path>
 * 与 /p/custom/:filesSha256/<path>。中心插件可取 main、styles 及 manifest integrity 中声明的其余浏览器运行时文件
 * （字体、WASM、图片、JSON、脚本分块；后台入口、Agent 产物与 skills/ 不分发），相对路径以 entry 所在目录为根。
 * path 含空段、`.`、`..` 或反斜杠时返回 400；公开读取按 IP 限流，超限返回 429 RATE_LIMITED。
 */
export type PublicShareStatus = "ok" | "not_found" | "cancelled" | "disabled" | "unavailable";
/** 无法读取时的响应体 details */
export interface PublicShareUnavailable {
  status: Exclude<PublicShareStatus, "ok">;
}

export type ReportReason = "copyright" | "illegal" | "spam" | "other";
/** POST /api/v1/public/reports */
export interface ReportRequest {
  shareId: string;
  reason: ReportReason;
  note?: string;
  contact?: string;
}

// ── 运营接口（只经服务绑定 AdminApi 调用） ──

export interface AdminActor {
  githubId: string;
  login: string;
}

export interface AdminShareFilter {
  /** 完整链接、shareId、标题关键词或 spaceId */
  query?: string;
  state?: "public" | "disabled" | "cancelled";
  reported?: boolean;
  updatedAfter?: number;
  spaceId?: string;
  cursor?: string;
}
export interface AdminShareRow {
  shareId: string;
  title: string;
  contentType: ShareContentType;
  spaceId: string;
  spaceShareCount: number;
  authorState: AuthorState;
  moderation: ModerationState;
  spaceState: SpaceState;
  publiclyVisible: boolean;
  updatedAt: number;
  openReports: number;
  topReportReason: ReportReason | null;
}
export interface AdminShareDetail extends AdminShareRow {
  revision: number;
  createdAt: number;
  createdByDevice: string;
  updatedByDevice: string;
  spaceUsage: SpaceUsage;
  resources: { snapshotBytes: number; images: number; imageBytes: number; customPlugins: number };
  /** 受控预览：纯文本段落与块占位，不含可执行内容。 */
  preview: (
    | { kind: "text"; text: string }
    | { kind: "image"; label: string; bytes: number }
    | { kind: "plugin"; label: string }
  )[];
  reports: { id: string; reason: ReportReason; note: string | null; createdAt: number }[];
  audit: AdminAuditEntry[];
}
export interface AdminAuditEntry {
  id: string;
  at: number;
  actor: string;
  action:
    | "disable_share"
    | "restore_share"
    | "ban_space"
    | "unban_space"
    | "restrict_devices"
    | "dismiss_reports"
    | "pause_uploads"
    | "resume_uploads";
  target: string;
  reason: string;
  note: string | null;
}
export interface AdminReportGroup {
  shareId: string;
  title: string | null;
  authorState: AuthorState;
  latestNote: string | null;
  topReason: ReportReason;
  count: number;
  latestAt: number;
}
export interface AdminSpaceDetail {
  spaceId: string;
  state: SpaceState;
  createdAt: number;
  usage: SpaceUsage;
  shareCount: number;
  devices: {
    deviceId: string;
    firstGrantedAt: number;
    lastUsedAt: number | null;
    restricted: boolean;
  }[];
}
export interface AdminLimits {
  uploadsPaused: boolean;
  limits: typeof SHARE_LIMITS;
  totalStoredBytes: number;
  totalStorageCapBytes: number;
}

export interface AdminReportFilter {
  state: "open" | "resolved" | "dismissed";
  /** 只列出含该类型举报（同一状态内）的分享；次数、最新说明与主要类型仍按该分享全部同状态举报统计。 */
  reason?: ReportReason;
  cursor?: string;
}

/**
 * `AdminApi` 方法失败时抛出的错误。经服务绑定传递时 RPC 只保证普通 Error 的 name、message
 * 与可序列化的自有属性（compatibility_date ≥ 2026-04-21 的增强错误序列化），调用方按 name 与 code 判断，不依赖 instanceof。
 */
export const SHARE_ADMIN_ERROR_NAME = "ShareAdminError";
export interface ShareAdminError {
  name: typeof SHARE_ADMIN_ERROR_NAME;
  message: string;
  code: ShareErrorCode;
  details?: unknown;
}
export function isShareAdminError(error: unknown): error is ShareAdminError {
  return (
    !!error &&
    typeof error === "object" &&
    (error as { name?: unknown }).name === SHARE_ADMIN_ERROR_NAME &&
    typeof (error as { code?: unknown }).code === "string"
  );
}

/** 分享服务导出的 WorkerEntrypoint `AdminApi` 方法签名；失败时抛出 ShareAdminError。 */
export interface ShareAdminApi {
  listShares(
    actor: AdminActor,
    filter: AdminShareFilter
  ): Promise<{ rows: AdminShareRow[]; nextCursor: string | null }>;
  getShare(actor: AdminActor, shareId: string): Promise<AdminShareDetail | null>;
  disableShare(
    actor: AdminActor,
    input: { shareId: string; reason: string; note?: string; keepReviewMaterial: boolean }
  ): Promise<AdminShareDetail>;
  restoreShare(
    actor: AdminActor,
    input: { shareId: string; reason: string }
  ): Promise<AdminShareDetail>;
  listReports(
    actor: AdminActor,
    input: AdminReportFilter
  ): Promise<{ rows: AdminReportGroup[]; nextCursor: string | null }>;
  dismissReports(actor: AdminActor, input: { shareId: string; reason: string }): Promise<void>;
  getSpace(actor: AdminActor, spaceId: string): Promise<AdminSpaceDetail | null>;
  banSpace(
    actor: AdminActor,
    input: { spaceId: string; reason: string; disableShares: boolean; restrictDevices: boolean }
  ): Promise<AdminSpaceDetail>;
  unbanSpace(
    actor: AdminActor,
    input: { spaceId: string; reason: string }
  ): Promise<AdminSpaceDetail>;
  listAudit(
    actor: AdminActor,
    input: { target?: string; cursor?: string }
  ): Promise<{ rows: AdminAuditEntry[]; nextCursor: string | null }>;
  getLimits(actor: AdminActor): Promise<AdminLimits>;
  setUploadsPaused(
    actor: AdminActor,
    input: { paused: boolean; reason: string }
  ): Promise<AdminLimits>;
}
