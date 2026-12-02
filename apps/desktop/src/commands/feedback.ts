import { FeedbackHostError } from "@/features/feedback/errors";
import { invoke, off, on } from "@/electron";
import { withModule } from "./module-init";
import type {
  AppFeedbackInboxSnapshot,
  AppFeedbackReplyInput,
  AppFeedbackReplyResult,
  FeedbackCommandFailure,
  AppFeedbackEnvironment,
  AppFeedbackLogInfo,
  AppFeedbackOpenOptions,
  AppFeedbackResult,
  AppFeedbackSubmitInput,
  FeedbackCapture,
  FeedbackCaptureSource,
} from "@/types/app-feedback";

const request = <T>(channel: string, ...args: unknown[]) =>
  withModule("app-feedback", () => invoke<T>(channel, ...args));

async function feedbackInvoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const value = await request<T | FeedbackCommandFailure>(channel, ...args);
  if (
    value &&
    typeof value === "object" &&
    "feedbackCommandError" in value &&
    value.feedbackCommandError === true
  ) {
    throw new FeedbackHostError(value.code, value.message, value.params);
  }
  return value as T;
}

/** 打开（或聚焦）独立反馈窗口；capture 时先截取发起窗口作为第一张截图 */
export function openFeedbackWindow(options: AppFeedbackOpenOptions = {}) {
  return feedbackInvoke<void>("app-feedback:open", options);
}

export function hideFeedbackWindow() {
  return request<void>("app-feedback:hide");
}

export function onFeedbackCloseRequested(listener: () => void) {
  on("app-feedback:close-requested", listener);
  return () => off("app-feedback:close-requested", listener);
}

/** 取走主进程暂存的截图（「截取当前窗口并反馈」产生） */
export function takePendingCaptures() {
  return request<FeedbackCapture[]>("app-feedback:take-pending");
}

/** 取走待打开的对话（来自系统通知；窗口挂载时调用） */
export function takePendingThread() {
  return request<string | null>("app-feedback:take-thread");
}

export function onOpenFeedbackThread(listener: () => void) {
  on("app-feedback:open-thread", listener);
  return () => off("app-feedback:open-thread", listener);
}

export function getFeedbackInbox() {
  return request<AppFeedbackInboxSnapshot>("app-feedback:inbox");
}

/** 打开「我的反馈」时拉一次，返回拉取后的收件箱 */
export function syncFeedbackInbox() {
  return feedbackInvoke<AppFeedbackInboxSnapshot>("app-feedback:sync");
}

export function onFeedbackInboxChanged(listener: (snapshot: AppFeedbackInboxSnapshot) => void) {
  on("app-feedback:changed", listener);
  return () => off("app-feedback:changed", listener);
}

/** 打开对话即标为已读；未读只记在本机 */
export function markFeedbackSeen(feedbackId: string) {
  return request<void>("app-feedback:mark-seen", feedbackId);
}

export function replyFeedback(input: AppFeedbackReplyInput) {
  return feedbackInvoke<AppFeedbackReplyResult>("app-feedback:reply", input);
}

export function onPendingCaptures(listener: () => void) {
  on("app-feedback:pending", listener);
  return () => off("app-feedback:pending", listener);
}

export function listCaptureSources() {
  return request<FeedbackCaptureSource[]>("app-feedback:list-windows");
}

export function captureWindow(windowId: number) {
  return feedbackInvoke<FeedbackCapture>("app-feedback:capture", windowId);
}

export function getFeedbackEnvironment() {
  return request<AppFeedbackEnvironment>("app-feedback:environment");
}

export function getFeedbackLogInfo() {
  return request<AppFeedbackLogInfo>("app-feedback:log-info");
}

export function revealFeedbackLogs() {
  return request<void>("app-feedback:reveal-logs");
}

/** 进入/退出标注时由主进程加宽/还原反馈窗口 */
export function setFeedbackAnnotating(annotating: boolean) {
  return request<void>("app-feedback:set-annotating", annotating);
}

export function submitFeedback(input: AppFeedbackSubmitInput) {
  return feedbackInvoke<AppFeedbackResult>("app-feedback:submit", input);
}
