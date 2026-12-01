export type NumberFormat = "number" | "currency" | "percent";

export interface NumberFormatConfig {
  /** 缺省为 number；百分比按小数存，0.8 显示为 80% */
  format?: NumberFormat;
  /** 缺省为自动：整数不带小数，其他保留两位 */
  precision?: number;
  thousandSeparator?: boolean;
  /** ISO 4217 代码，仅 currency 使用；缺省 CNY */
  currency?: string;
  /** 单位，仅 number 使用 */
  prefix?: string;
  suffix?: string;
}

export interface CurrencyDef {
  code: string;
  symbol: string;
  /** 选这个币种时的默认小数位 */
  precision: number;
}

export const CURRENCIES: readonly CurrencyDef[] = [
  { code: "CNY", symbol: "¥", precision: 2 },
  { code: "USD", symbol: "$", precision: 2 },
  { code: "EUR", symbol: "€", precision: 2 },
  { code: "GBP", symbol: "£", precision: 2 },
  { code: "JPY", symbol: "¥", precision: 0 },
  { code: "HKD", symbol: "HK$", precision: 2 },
];

export const DEFAULT_CURRENCY = "CNY";

export const currencyOf = (code: string | undefined): CurrencyDef =>
  CURRENCIES.find(item => item.code === code) ?? CURRENCIES[0];

/** 消掉乘除 100 带来的浮点尾巴（0.07 × 100 = 7.000000000000001） */
const roundFloat = (value: number) => Number(value.toPrecision(15));

/** 百分比列：存的小数 ↔ 用户看到和输入的百分数 */
export const percentToInput = (value: number) => roundFloat(value * 100);
export const inputToPercent = (value: number) => roundFloat(value / 100);

/** 数字格式的前后缀（符号与单位），编辑器用作输入框两侧的固定文字 */
export function numberAffixes(config?: NumberFormatConfig): { prefix: string; suffix: string } {
  const format = config?.format ?? "number";
  if (format === "currency") return { prefix: currencyOf(config?.currency).symbol, suffix: "" };
  if (format === "percent") return { prefix: "", suffix: "%" };
  return { prefix: config?.prefix ?? "", suffix: config?.suffix ?? "" };
}

/** 数字的显示文本：只改显示，不改存的值 */
export const formatNumber = (
  value: number | string | null,
  config?: NumberFormatConfig
): string => {
  if (value === null || value === undefined || value === "") return "";
  const numValue = typeof value === "string" ? parseFloat(value) : value;
  if (!Number.isFinite(numValue)) return "";

  const shown = config?.format === "percent" ? percentToInput(numValue) : numValue;
  const precision = config?.precision ?? (Number.isInteger(shown) ? 0 : 2);
  let digits = Math.abs(shown).toFixed(precision);
  if (config?.thousandSeparator) {
    const [integer, fraction] = digits.split(".");
    digits = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? `.${fraction}` : "");
  }
  // 舍入后为 0 的负数不带负号（-0.001 保留两位显示 0.00）
  const sign = shown < 0 && Number(digits.replace(/,/g, "")) !== 0 ? "-" : "";
  const { prefix, suffix } = numberAffixes(config);
  return `${sign}${prefix}${digits}${suffix}`;
};

/**
 * 解析字符串为数字：去掉符号、单位与千分位（「¥1,200」「80%」「1,200 元」）
 *
 * @returns 解析后的数值，解析失败返回 null
 */
export const parseNumber = (value: string | number | null): number | null => {
  if (value === null || value === undefined || value === "") return null;

  if (typeof value === "number") return value;

  const cleanValue = String(value)
    .replace(/[^\d.-]/g, "")
    .replace(/^(-)?0+(?=\d)/, "$1"); // 删除前导零，保留负号

  const num = parseFloat(cleanValue);
  return isNaN(num) ? null : num;
};
