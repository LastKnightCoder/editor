// 用户反馈的宿主通道封装：截图分块暂存与提交走 Rust（app_feedback 命令），
// 「我的反馈」收件箱的缓存、拉取与回复同样走 Rust；字段与上限以 apps/plugin-portal/contracts 的 AppFeedback* 为准。

import { invoke } from "@tauri-apps/api/core";

export type AppFeedbackKind = "bug" | "idea" | "other";

export const APP_FEEDBACK_LIMITS = {
  message: 4000,
  contact: 200,
  images: 3,
  imageBytes: 1536 * 1024,
  reply: 2000,
} as const;

export class MobileFeedbackError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly params?: Record<string, string | number | boolean>
  ) {
    super(message);
    this.name = "MobileFeedbackError";
  }
}

async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(name, args);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && "message" in error) {
      const issue = error as {
        status: number;
        code: string;
        message: string;
        params?: Record<string, string | number | boolean>;
      };
      throw new MobileFeedbackError(issue.status, issue.code, issue.message, issue.params);
    }
    throw error;
  }
}

export interface FeedbackUiContext {
  osVersion: string;
  theme: string;
  locale: string;
}

export interface FeedbackSubmitInput {
  kind: AppFeedbackKind;
  message: string;
  includeContext: boolean;
  uiContext: FeedbackUiContext;
  /** 同一份草稿重试复用，服务端据此去重 */
  clientRequestId: string;
  imageIds: string[];
  includeLogs: boolean;
}

export type FeedbackSubmitResult =
  | { ok: true; id: string }
  | {
      ok: false;
      reason: "network" | "limit" | "invalid" | "forbidden" | "server";
      message: string;
      code?: string;
      params?: Record<string, string | number | boolean>;
    };

// Android 保留字符串 IPC，每次只编码当前块（与 uploadResource 同一模式）
const IMAGE_CHUNK_BYTES = 256 * 1024;

/** 把压缩好的截图分块写入 Rust 暂存区，返回后即可在提交时引用该 id */
export async function stageFeedbackImage(id: string, bytes: Uint8Array): Promise<void> {
  for (let offset = 0; offset < bytes.length; offset += IMAGE_CHUNK_BYTES) {
    const slice = bytes.subarray(offset, Math.min(offset + IMAGE_CHUNK_BYTES, bytes.length));
    let binary = "";
    for (let index = 0; index < slice.length; index += 32768)
      binary += String.fromCharCode(...slice.subarray(index, index + 32768));
    await command("app_feedback_image_write", { id, offset, chunk: btoa(binary) });
  }
}

export function discardFeedbackImage(id: string): void {
  void command("app_feedback_image_discard", { id }).catch(() => undefined);
}

export function submitFeedback(input: FeedbackSubmitInput): Promise<FeedbackSubmitResult> {
  return command<FeedbackSubmitResult>("app_feedback_submit", { input });
}

export type AppFeedbackPublicStatus = "received" | "doing" | "waiting_user" | "done";
export type AppFeedbackAttachmentKind = "image" | "log" | "perf";

export interface AppFeedbackReply {
  id: string;
  author: "staff" | "user";
  body: string;
  /** 开发者请求补充时希望附带的内容 */
  requests: AppFeedbackAttachmentKind[];
  attachments: { id: string; kind: AppFeedbackAttachmentKind; mime: string; size: number }[];
  createdAt: string;
}

export interface AppFeedbackMineItem {
  id: string;
  kind: AppFeedbackKind;
  message: string;
  imageCount: number;
  status: AppFeedbackPublicStatus;
  replies: AppFeedbackReply[];
  createdAt: string;
  publicUpdatedAt: string;
}

export interface AppFeedbackInboxSnapshot {
  /** 宿主的本机快照版本，包含标已读等不改变同步时间的变更 */
  revision: number;
  items: (AppFeedbackMineItem & { unread: boolean })[];
  /** 最近一次成功拉取的本机时间（毫秒）；从未拉取为 null */
  lastSyncedAt: number | null;
}

/** 需要提醒用户的变化 */
export interface AppFeedbackNotice {
  feedbackId: string;
  kind: "reply" | "waiting_user" | "done";
  message: string;
}

export interface FeedbackReplyInput {
  feedbackId: string;
  body: string;
  /** 同一份回复草稿重试复用，服务端据此去重 */
  clientRequestId: string;
  imageIds: string[];
  includeLogs: boolean;
}

export type FeedbackReplyResult =
  | { ok: true; item: AppFeedbackMineItem }
  | Extract<FeedbackSubmitResult, { ok: false }>;

/** 本机缓存的收件箱快照 */
export function readFeedbackInbox(): Promise<AppFeedbackInboxSnapshot> {
  return command<AppFeedbackInboxSnapshot>("app_feedback_inbox");
}

/**
 * 按协议时机拉取收件箱：reason 为 foreground（回到前台，距上次需超过 1 小时）或 open
 * （打开「我的反馈」，1 分钟）。返回本地快照与这次拉取产生的提醒；失败不打扰用户。
 */
export function syncFeedbackInbox(
  reason: "foreground" | "open"
): Promise<{ snapshot: AppFeedbackInboxSnapshot; notices: AppFeedbackNotice[]; synced: boolean }> {
  return command("app_feedback_inbox_sync", { reason });
}

/** 打开对话即标为已读，返回更新后的快照 */
export function markFeedbackSeen(feedbackId: string): Promise<AppFeedbackInboxSnapshot> {
  return command<AppFeedbackInboxSnapshot>("app_feedback_mark_seen", { feedbackId });
}

export function replyFeedback(input: FeedbackReplyInput): Promise<FeedbackReplyResult> {
  return command<FeedbackReplyResult>("app_feedback_reply", { input });
}
