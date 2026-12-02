import type { TagColor } from "@tau/ui";
import type {
  AdminAuditEntry,
  AdminShareRow,
  ReportReason,
  ShareContentType,
} from "@tau/share-cloudflare/contracts";

export const SHARE_ORIGIN = "https://share.taunote.app";
export const publicUrl = (shareId: string) => `${SHARE_ORIGIN}/${encodeURIComponent(shareId)}`;

export const CONTENT_TYPE_LABELS: Record<ShareContentType, string> = {
  doc: "项目文档",
  article: "文章",
  card: "卡片",
};
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  copyright: "侵犯版权",
  illegal: "违法或有害",
  spam: "垃圾或诈骗",
  other: "其他",
};
export const AUDIT_ACTION_LABELS: Record<AdminAuditEntry["action"], string> = {
  disable_share: "停止公开",
  restore_share: "恢复许可",
  ban_space: "封禁空间",
  unban_space: "解除封禁",
  restrict_devices: "限制设备",
  dismiss_reports: "驳回举报",
  pause_uploads: "暂停接收上传",
  resume_uploads: "恢复接收上传",
};

/** 由作者状态、平台许可、空间状态推出的「当前」 */
export function currentState(
  row: Pick<AdminShareRow, "publiclyVisible" | "moderation" | "authorState" | "spaceState">
): { label: string; color: TagColor } {
  if (row.publiclyVisible) return { label: "公开中", color: "green" };
  if (row.moderation === "disabled") return { label: "平台停用", color: "red" };
  if (row.authorState === "cancelled") return { label: "作者已取消", color: "gray" };
  if (row.spaceState === "banned") return { label: "空间已封禁", color: "red" };
  return { label: "不可访问", color: "yellow" };
}

/** 搜索框接受完整链接：识别 share.taunote.app/<shareId> 中的分享 ID */
export function recognizeShareId(query: string): string | null {
  const text = query.trim();
  try {
    const url = new URL(text);
    if (url.origin !== SHARE_ORIGIN) return null;
    const id = decodeURIComponent(url.pathname.split("/").filter(Boolean)[0] ?? "");
    return /^[\w-]{1,80}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** 限流与容量参数的中文名；未登记的键原样显示 */
export const LIMIT_LABELS: Record<string, { label: string; unit: "bytes" | "ms" | "count" }> = {
  spaceQuotaBytes: { label: "每个空间总额度", unit: "bytes" },
  imageMaxBytes: { label: "单张图片上限", unit: "bytes" },
  publishMaxNewBytes: { label: "单次发布新增上限", unit: "bytes" },
  snapshotMaxBytes: { label: "正文快照上限", unit: "bytes" },
  updateBufferBytes: { label: "更新临时缓冲", unit: "bytes" },
  concurrentPublishesPerSpace: { label: "每个空间同时发布数", unit: "count" },
  publishTtlMs: { label: "发布任务存活", unit: "ms" },
  stagingTtlMs: { label: "暂存对象存活", unit: "ms" },
  previousRevisionRetentionMs: { label: "旧修订保留", unit: "ms" },
  unreferencedGraceMs: { label: "未引用资源宽限期", unit: "ms" },
  reviewRetentionMs: { label: "停用复核保留", unit: "ms" },
  pairingTtlMs: { label: "配对码有效期", unit: "ms" },
  statusCacheSeconds: { label: "状态缓存（秒）", unit: "count" },
  newSpacesPerDevicePerDay: { label: "新建空间 · 每设备每日", unit: "count" },
};

export function formatDuration(ms: number): string {
  if (ms >= 86_400_000 && ms % 86_400_000 === 0) return `${ms / 86_400_000} 天`;
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000} 小时`;
  return `${Math.round(ms / 60_000)} 分钟`;
}
