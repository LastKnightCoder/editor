import type { AppFeedbackAttachmentKind, AppFeedbackMineItem } from "@/types/app-feedback";

export function formatFeedbackSize(bytes: number, locale: string): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024)).toLocaleString(locale)} KB`
    : `${(bytes / 1024 / 1024).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

/** 11月27日 14:20；不是今年的时间带上年份 */
export function formatFeedbackTime(value: number | string, locale: string): string {
  const date = new Date(value);
  const options: Intl.DateTimeFormatOptions = {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  return new Intl.DateTimeFormat(locale, options).format(date);
}

/** 「等待补充」时最后一条开发者回复请求的附件；其余状态为空 */
export function openRequests(item: AppFeedbackMineItem): AppFeedbackAttachmentKind[] {
  if (item.status !== "waiting_user") return [];
  return item.replies.findLast(reply => reply.author === "staff")?.requests ?? [];
}

/** 列表与标题里的一行摘要 */
export function feedbackFirstLine(text: string): string {
  return text.trim().split("\n")[0];
}
