const dateTime = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const shortDateTime = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const toDate = (value: string | number | null | undefined) => {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** ISO 或毫秒时间 → 本地时间 */
export function formatTime(value: string | number | null | undefined): string {
  const date = toDate(value);
  return date ? dateTime.format(date) : "—";
}
/** 列表里的短时间：月-日 时:分 */
export function formatShortTime(value: string | number | null | undefined): string {
  const date = toDate(value);
  return date ? shortDateTime.format(date) : "—";
}

/** 列表里的相对时间：一周内说「N 天前」，更早给日期 */
export function formatRelative(
  value: string | number | null | undefined,
  now = Date.now()
): string {
  const date = toDate(value);
  if (!date) return "—";
  const minutes = Math.floor((now - date.getTime()) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? "昨天" : `${days} 天前`;
  return formatShortTime(value).slice(0, 5);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
