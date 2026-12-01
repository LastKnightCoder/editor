/**
 * 粘贴与导入共用的文本解析：把表格软件里常见的写法转成字段值。
 * 解析不了返回 undefined，由调用方计为「没能转换」并留空。
 */

/** 数字：允许千分位、空格、常见货币符号与前后空白 */
export function parseNumberText(text: string): number | undefined {
  const cleaned = text
    .trim()
    .replace(/^[¥$€£￥]\s*/, "")
    .replace(/[,，\s](?=\d{3}(\D|$))/g, "");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : undefined;
}

const TRUE_WORDS = new Set(["true", "yes", "y", "1", "是", "对", "✓", "✔", "☑", "x"]);
const FALSE_WORDS = new Set(["false", "no", "n", "0", "否", "错", "✗", "✘", "☐"]);

export function parseBooleanText(text: string): boolean | undefined {
  const word = text.trim().toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  return undefined;
}

export interface ParsedDate {
  /** 本地时区的毫秒时间戳 */
  time: number;
  /** 文本里带了时分 */
  hasTime: boolean;
}

const localTime = (year: number, month: number, day: number, hour = 0, minute = 0) => {
  const date = new Date(year, month - 1, day, hour, minute);
  // 拒绝 2 月 30 日这类被 Date 自动进位的值
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date.getTime()
    : undefined;
};

/**
 * 日期：2026-03-01、2026/3/1、2026.3.1、2026年3月1日、3月1日（今年），可带 HH:mm；
 * 也接受带时区的 ISO 时间。年份必须在 1000–9999 之间。
 */
export function parseDateText(text: string, now = new Date()): ParsedDate | undefined {
  const value = text.trim();
  if (!value) return undefined;
  const time = /(?:\s+|T)(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value);
  const datePart = time ? value.slice(0, time.index) : value;
  const hour = time ? Number(time[1]) : 0;
  const minute = time ? Number(time[2]) : 0;
  if (time && (hour > 23 || minute > 59)) return undefined;
  const full = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(datePart);
  const short = /^(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/.exec(datePart);
  let parsed: number | undefined;
  if (full) parsed = localTime(Number(full[1]), Number(full[2]), Number(full[3]), hour, minute);
  else if (short)
    parsed = localTime(now.getFullYear(), Number(short[1]), Number(short[2]), hour, minute);
  else if (/^\d{4}-\d{2}-\d{2}T.+(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    const iso = Date.parse(value);
    parsed = Number.isFinite(iso) ? iso : undefined;
    return parsed === undefined ? undefined : { time: parsed, hasTime: true };
  }
  if (parsed === undefined) return undefined;
  const year = new Date(parsed).getFullYear();
  if (year < 1000 || year > 9999) return undefined;
  return { time: parsed, hasTime: Boolean(time) };
}

/** 评分：数字或一串星号；超出范围、不在步长上时返回 undefined */
export function parseStarText(text: string, max = 5, step = 0.5): number | undefined {
  const value = text.trim();
  const stars = /^[★⭐]+$/u.exec(value);
  const number = stars ? [...value].length : parseNumberText(value);
  if (number === undefined || number < 0 || number > max) return undefined;
  return Math.abs(number / step - Math.round(number / step)) < 1e-9 ? number : undefined;
}

/** 进度：50%、3/10，或 0–100 的数字（按百分比） */
export function parseProgressText(text: string): { current: number; target: number } | undefined {
  const value = text.trim();
  const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(value);
  if (fraction) {
    const target = Number(fraction[2]);
    return target > 0 ? { current: Number(fraction[1]), target } : undefined;
  }
  const percent = parseNumberText(value.replace(/%$/, ""));
  if (percent === undefined || percent < 0 || percent > 100) return undefined;
  return { current: percent, target: 100 };
}

/** 一格里的多个名字：按逗号、顿号、分号与换行拆分 */
export function splitNames(text: string): string[] {
  return text
    .split(/[,，、;；\n]/)
    .map(item => item.trim())
    .filter(Boolean);
}
