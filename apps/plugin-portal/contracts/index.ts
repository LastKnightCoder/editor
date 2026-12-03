export type {
  CenterManifest,
  CenterHost,
  CenterCatalogQuery,
  CenterCatalogPage,
  CenterCatalogEntry,
  CenterVersion,
  CenterRelease,
  CenterReason,
  CenterCompatibility,
  CenterResolution,
  CenterStatusItem,
  PluginCenterClient,
  PluginLocalizedMetadata,
  PluginManifestI18n,
} from "@tau/plugins/center";
import type { PluginCategory } from "@tau/plugins/package";
import { DISTRIBUTION_LIMITS } from "@tau/plugins/template";

export type { PluginCategory };

export const LIMITS = {
  ...DISTRIBUTION_LIMITS,
  readmeBytes: 128 * 1024,
} as const;

export type ErrorCode =
  | "COMMENT_REQUEST_CONFLICT"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "REVISION_CONFLICT"
  | "SUBMISSION_LOCKED"
  | "VERSION_ALREADY_SUBMITTED"
  | "PLUGIN_OWNERSHIP_CONFLICT"
  | "UPLOAD_STATE_CONFLICT"
  | "UPLOAD_EXPIRED"
  | "LIMIT_EXCEEDED"
  | "UPLOAD_TOO_LARGE"
  | "INVALID_PACKAGE"
  | "UPLOAD_NOT_READY"
  | "REPOSITORY_NOT_ALLOWED"
  | "GITHUB_UNAVAILABLE"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface ApiError {
  error: { code: ErrorCode; message: string; fields?: Record<string, string>; requestId: string };
}
export interface ApiResult<T> {
  data: T;
}
export interface User {
  id: string;
  login: string;
  avatarUrl: string;
}
export interface Session {
  user: User | null;
  csrfToken: string | null;
  reviewer: boolean;
}
export type PackageManifest = import("@tau/plugins/center").CenterManifest;
export interface PackageContent {
  manifest: PackageManifest;
  readme: string;
  readmes?: Readonly<Record<string, string>>;
  changelog: string | null;
}
export type UploadStatus = "awaiting_upload" | "checking" | "ready" | "invalid";
export interface Upload {
  id: string;
  status: UploadStatus;
  fileName: string;
  size: number;
  sha256: string | null;
  content: PackageContent | null;
  error: { code: ErrorCode; message: string } | null;
  createdAt: string;
}
export interface CreateUpload {
  fileName: string;
  size: number;
}
export interface UploadTicket {
  upload: Upload;
  uploadUrl: string;
  method: "PUT";
  headers: { "Content-Type": "application/octet-stream" };
}
export type SubmissionStatus =
  | "draft"
  | "pending_review"
  | "changes_requested"
  | "rejected"
  | "approved"
  | "superseded";
export type ReviewDecision = "approve" | "request_changes" | "reject";
export interface ReviewRequest {
  systemReviewConfirmed?: boolean;
  revision: number;
  decision: ReviewDecision;
  comment: string;
}
export interface ReviewRecord {
  systemReviewed?: boolean;
  id: string;
  revision: number;
  packageUploadId: string;
  sha256: string;
  manifest: PackageManifest;
  repository: string;
  commit: string;
  reviewer: User;
  decision: ReviewDecision;
  comment: string;
  createdAt: string;
}
export interface Release {
  systemReviewed?: boolean;
  revokedAt?: string | null;
  id: string;
  pluginId: string;
  version: string;
  state: "pending" | "publishing" | "published" | "failed";
  sha256: string;
  size: number;
  error: string | null;
  publishedAt: string | null;
  downloadUrl: string | null;
}
export type PublicPublisher = Pick<User, "login" | "avatarUrl">;
/** 匿名公开的已发布版本详情。 */
/** 已发布版本列表项：附带该版本 manifest，供版本历史与审核对比使用。 */
export interface ReleaseSummary extends Release {
  manifest: PackageManifest;
}
export interface ReleasePage {
  items: ReleaseSummary[];
  nextCursor: string | null;
}
export interface PublicRelease extends Release {
  content: PackageContent;
  repository: string;
  commit: string;
  publisher: PublicPublisher;
}
export interface CatalogVersion {
  releaseId: string;
  version: string;
  minAppVersion: string;
  publishedAt: string;
  size: number;
  sha256: string;
  downloadUrl: string;
}
/** 插件中心目录项：每个插件一条，资料取自最高已发布版本。 */
export interface CatalogEntry {
  downloadsTotal: number;
  downloads7d: number;
  /** 当前有效喜欢数，口径同 PluginCommunity.likes。 */
  likes: number;
  pluginId: string;
  name: string;
  description: string;
  publisher: PublicPublisher;
  repository: string;
  /** 取自 latest，作者未填写时为空数组。 */
  categories: PluginCategory[];
  /** 取自 latest，供客户端本地搜索；界面不作为标签展示。 */
  keywords: string[];
  /** 可选多语言展示资料（名称、简介、关键词），未提供时省略。 */
  i18n?: import("@tau/plugins/center").PluginManifestI18n;
  /** 作者可选声明的插件支持语言，未提供时省略。 */
  locales?: readonly string[];
  latest: CatalogVersion;
  /** 当前客户端可安装的最高版本；没有兼容版本时为 null，不回退到 latest。 */
  compatible: CatalogVersion | null;
}
export interface Catalog {
  items: CatalogEntry[];
  nextCursor: string | null;
  windowStart: string;
  /** 各分类插件数，受 q 影响、不受 category 影响；仅首页返回，翻页为 null。 */
  categoryCounts: Partial<Record<PluginCategory, number>> | null;
}
export type CatalogSort = "downloads7d" | "downloadsTotal" | "updated";
export interface DownloadStatistics {
  downloadsTotal: number;
  downloads7d: number;
  windowStart: string;
}
export interface VisitorSession {
  visitorId: string;
  /** 仅无 Origin 的桌面申请返回，网页通过 HttpOnly Cookie 使用。 */
  token?: string;
}
/** CI 提交结果；被新版替代时不触发自动批准或发布。 */
export interface CiRelease {
  pluginId: string;
  version: string;
  submissionId: string;
  status: Extract<
    SubmissionStatus,
    "pending_review" | "changes_requested" | "approved" | "superseded"
  >;
  autoApproved: boolean;
  release: Release | null;
}
export interface ReviewDetails {
  reviews: ReviewRecord[];
  release: Release | null;
}
/** 提交最近一条审核或站内反馈的摘要，列表据此显示「最新动态」。 */
export interface SubmissionEvent {
  kind: "review" | "feedback";
  /** kind=review 时为审核决定，feedback 为 null。 */
  decision: ReviewDecision | null;
  role: "author" | "reviewer";
  login: string;
  /** 正文前 120 个字符，审核通过且无意见时为空串。 */
  excerpt: string;
  createdAt: string;
}
/** 插件被管理员禁用的信息；作者可见，用于整改。 */
export interface PluginDisabled {
  reason: string;
  at: string;
}
export interface SubmissionSupersession {
  submissionId: string;
  version: string;
}
export interface Submission {
  id: string;
  revision: number;
  status: SubmissionStatus;
  /** 已被新版替代时，指向通过审核的新版提交。 */
  supersededBy?: SubmissionSupersession;
  packageUploadId: string | null;
  content: PackageContent | null;
  repository: string;
  commit: string | null;
  canEdit: boolean;
  /** 当前登录者就是作者；审核者读他人记录时为 false，用于隐藏撤回、删除等作者操作。 */
  owned: boolean;
  repositoryId: string | null;
  /** 「发布新版本」预绑定或提交时确定的插件 ID；未确定为 null。 */
  pluginId: string | null;
  /** 所属插件被禁用时非空；禁用只切断公开可见性，不阻止整改提交。 */
  disabled: PluginDisabled | null;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  lastEvent: SubmissionEvent | null;
}
/** 创建草稿必须带已校验通过的插件包；pluginId 仅「发布新版本」路径传入。 */
export interface CreateSubmission {
  clientRequestId: string;
  packageUploadId: string;
  pluginId?: string;
}
export interface SaveSubmission {
  revision: number;
  packageUploadId: string | null;
  repository: string;
}
/** 列表范围内各状态的条数，不受 status 筛选与分页影响。 */
export type SubmissionCounts = Record<SubmissionStatus, number>;
export interface SubmissionPage {
  items: Submission[];
  nextCursor: string | null;
  counts: SubmissionCounts;
}
/** 提交摘要：不含 README 等包内容，供按插件归组的列表使用。 */
export interface SubmissionSummary {
  id: string;
  status: SubmissionStatus;
  supersededBy?: SubmissionSupersession;
  /** 预绑定或包内插件 ID；都没有的草稿为 null。 */
  pluginId: string | null;
  name: string | null;
  version: string | null;
  /** 是否已关联插件包；预绑定草稿可能有 pluginId 而没有包。 */
  hasPackage: boolean;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  lastEvent: SubmissionEvent | null;
}
/** 同一插件的全部提交，按创建时间倒序；pluginId 为 null 的一组是未上传包的草稿。 */
export interface SubmissionGroup {
  pluginId: string | null;
  name: string | null;
  /** 该插件被管理员禁用时非空。 */
  disabled: PluginDisabled | null;
  submissions: SubmissionSummary[];
}
export interface SubmissionGroups {
  /** 按组内最近活动时间倒序。 */
  groups: SubmissionGroup[];
}
export interface SubmissionQuery {
  /** review 为审核范围（仅审核者），默认本人提交。 */
  scope: "mine" | "review";
  status: SubmissionStatus | null;
  cursor: string | null;
}
export interface FeedbackMessage {
  id: string;
  author: { id: string; login: string };
  role: "author" | "reviewer";
  message: string;
  createdAt: string;
}

export interface PluginComment {
  id: string;
  message: string;
  createdAt: string;
  canDelete: boolean;
  deleted: boolean;
}
export interface PluginCommunity {
  likes: number;
  liked: boolean;
  comments: PluginComment[];
  nextCursor: string | null;
}

export type ModerationAction = "delete_comment" | "suspend_visitor" | "restore_visitor";
export interface ModerationInput {
  commentId: string;
  action: ModerationAction;
  reason: string;
  revision: number;
  clientRequestId: string;
}
export interface ModerationComment {
  id: string;
  pluginId: string;
  visitorId: string;
  message: string;
  createdAt: string;
  deleted: boolean;
  suspended: boolean;
  visitorRevision: number;
}
export interface ModerationFilter {
  pluginId: string;
  visitorId: string;
  status: "visible" | "deleted" | "all";
}
export interface ModerationEvent {
  id: string;
  reviewer: string;
  commentId: string;
  visitorId: string;
  action: ModerationAction;
  reason: string;
  createdAt: string;
}
export interface ModerationPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** 插件禁用只切断公开可见性（目录、搜索、版本、下载、统计、社区），不影响作者提交与审核。 */
export type PluginModerationAction = "disable_plugin" | "enable_plugin";
export interface PluginModerationInput {
  pluginId: string;
  action: PluginModerationAction;
  /** 作者可见，用于说明整改方向。 */
  reason: string;
  clientRequestId: string;
}
export interface PluginModerationEvent {
  id: string;
  reviewer: string;
  pluginId: string;
  action: PluginModerationAction;
  reason: string;
  createdAt: string;
}
/** 管理端视角的禁用详情，额外记录操作管理员 ID。 */
export interface ManagedPluginDisabled extends PluginDisabled {
  by: string;
}
/** 管理端插件条目：含禁用插件；资料取最高已发布版本。 */
export interface ManagedPlugin {
  pluginId: string;
  name: string | null;
  publisher: PublicPublisher;
  repository: string;
  releaseCount: number;
  latestVersion: string | null;
  latestPublishedAt: string | null;
  downloadsTotal: number;
  disabled: ManagedPluginDisabled | null;
}
export interface ManagedPluginFilter {
  /** 对插件 ID 与任一已发布版本名称做不区分大小写的包含匹配。 */
  q: string;
  status: "all" | "active" | "disabled";
}

/** 桌面端用户反馈（0010）：匿名身份提交，管理员在工作台处理。 */
export const APP_FEEDBACK_LIMITS = {
  message: 4000,
  contact: 200,
  images: 3,
  imageBytes: 1536 * 1024,
  /** 普通日志与性能日志各一份，均为 gzip。 */
  logBytes: 3 * 1024 * 1024,
  requestBytes: 12 * 1024 * 1024,
  perVisitorDaily: 5,
  perIpDaily: 20,
  note: 4000,
  reply: 2000,
  /** 每条反馈里用户最多追加的回复数 */
  userRepliesPerFeedback: 20,
  /** 每个匿名身份每天（UTC）最多追加的回复数 */
  userRepliesPerVisitorDaily: 20,
  /** GET mine 单次最多返回的反馈条数 */
  inboxItems: 50,
} as const;
export type AppFeedbackKind = "bug" | "idea" | "other";
/** 内部处理状态，只有管理员可见。 */
export type AppFeedbackStatus = "new" | "doing" | "waiting_user" | "done" | "ignored";
/**
 * 反馈者看到的状态。由服务端单独存储：内部改为 new/doing/waiting_user/done 时同步为
 * received/doing/waiting_user/done；改为 ignored 时保持原值，反馈者看不到任何变化。
 */
export type AppFeedbackPublicStatus = "received" | "doing" | "waiting_user" | "done";
export type AppFeedbackReplyAuthor = "staff" | "user";
export type AppFeedbackAttachmentKind = "image" | "log" | "perf";
export interface AppFeedbackReply {
  id: string;
  author: AppFeedbackReplyAuthor;
  /** staff 回复 1 至 2000 字；user 回复带附件时可为空串 */
  body: string;
  /** staff 请求补充时希望对方附带的内容，客户端据此展开回复框的对应部分；其余为空数组 */
  requests: AppFeedbackAttachmentKind[];
  /** 只有 user 回复会有；反馈者看到的是自己附件的元数据，内容只能经管理员接口读取 */
  attachments: AppFeedbackAttachment[];
  /** 写下 staff 回复的管理员 GitHub login；只在管理接口返回，旧回复为 null */
  staffLogin?: string | null;
  createdAt: string;
}
/** 用户可整体关闭；字段均为客户端自报，仅作排查参考。 */
export interface AppFeedbackContext {
  appVersion?: string;
  platform?: string;
  osVersion?: string;
  arch?: string;
  page?: string;
  theme?: string;
  locale?: string;
}
/** multipart 的 meta 字段；图片字段名 image（可重复），日志字段名 log / perf。 */
export interface AppFeedbackSubmit {
  kind: AppFeedbackKind;
  message: string;
  contact: string | null;
  context: AppFeedbackContext | null;
  clientRequestId: string;
}
export interface AppFeedbackReceipt {
  id: string;
  createdAt: string;
}
export interface AppFeedbackAttachment {
  id: string;
  kind: AppFeedbackAttachmentKind;
  mime: string;
  size: number;
}
export interface AppFeedbackSummary {
  id: string;
  kind: AppFeedbackKind;
  status: AppFeedbackStatus;
  message: string;
  visitorId: string;
  appVersion: string | null;
  platform: string | null;
  /** 首次提交与全部回复的附件合计 */
  imageCount: number;
  hasLogs: boolean;
  /** 最近一条回复的作者；为 user 时列表标出「用户有新回复」 */
  lastReplyAuthor: AppFeedbackReplyAuthor | null;
  createdAt: string;
}
export interface AppFeedbackDetail extends AppFeedbackSummary {
  contact: string | null;
  context: AppFeedbackContext | null;
  note: string;
  revision: number;
  /** 只含首次提交的附件；回复的附件挂在各自的 reply 上 */
  attachments: AppFeedbackAttachment[];
  publicStatus: AppFeedbackPublicStatus;
  publicUpdatedAt: string;
  /** 按 createdAt 正序 */
  replies: AppFeedbackReply[];
  updatedAt: string;
}
export interface AppFeedbackFilter {
  status: AppFeedbackStatus | "all";
  kind: AppFeedbackKind | "all";
  /** 精确匹配匿名身份 */
  visitorId: string;
}
export interface AppFeedbackPage extends ModerationPage<AppFeedbackSummary> {
  counts: Record<AppFeedbackStatus, number>;
}
export interface AppFeedbackUpdate {
  status?: AppFeedbackStatus;
  note?: string;
  revision: number;
}
/** 管理员回复，可在同一事务里改状态（「请求补充」= waiting_user，「已修复并告知」= done）。 */
export interface AppFeedbackStaffReplyInput {
  body: string;
  status?: AppFeedbackStatus;
  /** 只在 status 为 waiting_user 时允许非空，元素不重复 */
  requests?: AppFeedbackAttachmentKind[];
  revision: number;
  clientRequestId: string;
}
/**
 * 反馈者追加回复：multipart 的 meta 字段，附件字段与提交相同（image 可重复、log、perf）。
 * body 与附件至少有一项。
 */
export interface AppFeedbackUserReplyInput {
  body: string;
  clientRequestId: string;
}
/** 反馈者自己能看到的一条反馈：不含联系方式、环境、内部备注与内部状态。 */
export interface AppFeedbackMineItem {
  id: string;
  kind: AppFeedbackKind;
  message: string;
  /** 首次提交附带的截图数 */
  imageCount: number;
  status: AppFeedbackPublicStatus;
  replies: AppFeedbackReply[];
  createdAt: string;
  /** 只在对反馈者可见的变化时更新：管理员回复、对外状态变化、反馈者自己回复 */
  publicUpdatedAt: string;
}
export interface AppFeedbackInbox {
  items: AppFeedbackMineItem[];
  /** 下次轮询作为 since 传回；取服务端时钟，客户端不用本机时间 */
  serverTime: string;
}

// ── 管理接口（WorkerEntrypoint `AdminApi`，只经服务绑定调用，无公网路由） ──

/** 统一管理后台核身后传入的管理员；服务端信任服务绑定来源，不再自行鉴权。 */
export interface AdminActor {
  githubId: string;
  login: string;
}
export type AdminResult<T> =
  | { data: T }
  | { error: { status: number; code: ErrorCode; message: string } };
export interface AppFeedbackListInput extends AppFeedbackFilter {
  cursor?: string | null;
}
/** 附件内容以流返回，由调用方原样转发。 */
export interface AppFeedbackAttachmentFile {
  body: ReadableStream<Uint8Array>;
  mime: string;
  size: number;
  /** 图片可内联查看；日志一律按下载处理 */
  inline: boolean;
  filename: string;
}
export interface FeedbackAdminApi {
  listFeedback(
    actor: AdminActor,
    input: AppFeedbackListInput
  ): Promise<AdminResult<AppFeedbackPage>>;
  getFeedback(actor: AdminActor, id: string): Promise<AdminResult<AppFeedbackDetail>>;
  updateFeedback(
    actor: AdminActor,
    id: string,
    input: AppFeedbackUpdate
  ): Promise<AdminResult<AppFeedbackDetail>>;
  replyFeedback(
    actor: AdminActor,
    id: string,
    input: AppFeedbackStaffReplyInput
  ): Promise<AdminResult<AppFeedbackDetail>>;
  getAttachment(
    actor: AdminActor,
    feedbackId: string,
    attachmentId: string
  ): Promise<AdminResult<AppFeedbackAttachmentFile>>;
}
