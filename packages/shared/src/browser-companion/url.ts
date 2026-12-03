/**
 * 网页伴读 URL 归一化（桌面端与浏览器扩展的单一事实源）：
 * - 去掉 #hash；
 * - 保守剥离明确的全局追踪参数与少量站点级短名追踪参数；
 * - 保留所有业务 / 内容 / 鉴权参数，并对剩余查询参数按 key/value 字典序稳定排列；
 * - 不改写路径大小写、非根路径尾斜杠、www. 或协议，确保规范化结果可直接回访。
 */

export const DEFAULT_WEB_PAGE_URL_MAX_CHARS = 4000;

export interface StrippedTrackingParam {
  key: string;
  value: string;
}

export interface WebPageUrlInfo {
  canonical: string;
  stripped: StrippedTrackingParam[];
  hashRemoved: boolean;
}

const GLOBAL_PREFIXES = ["utm_", "mtm_", "pk_", "hsa_", "mc_", "oly_", "spm_"] as const;

const GLOBAL_EXACT = new Set<string>([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "twclid",
  "ttclid",
  "li_fat_id",
  "yclid",
  "igshid",
  "igsh",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
  "vero_id",
  "vero_conv",
  "wickedid",
  "epik",
  "spm_id_from",
  "vd_source",
  "from_spmid",
  "share_source",
  "share_medium",
  "share_plat",
  "share_session_id",
  "share_tag",
  "share_times",
  "hybrid_search_source",
  "hybrid_search_extra",
  "chksm",
  "exportkey",
  "pass_ticket",
  "wx_header",
  "isappinstalled",
  "clicktime",
  "enterid",
  "ascene",
  "devicetype",
  "subscene",
]);

interface SiteTrackingRule {
  match: (host: string) => boolean;
  params: ReadonlySet<string>;
}

const SITE_RULES: readonly SiteTrackingRule[] = [
  {
    match: host => host === "mp.weixin.qq.com",
    params: new Set([
      "from",
      "scene",
      "mpshare",
      "srcid",
      "sharer_shareinfo",
      "sharer_shareinfo_first",
    ]),
  },
  {
    match: host => host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be",
    params: new Set(["si", "feature", "pp"]),
  },
  {
    match: host => host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com"),
    params: new Set(["s", "t"]),
  },
  {
    match: host => host === "bilibili.com" || host.endsWith(".bilibili.com"),
    params: new Set(["buvid", "bbid", "is_story_h5", "plat_id", "unique_k"]),
  },
  {
    match: host => host === "zhihu.com" || host.endsWith(".zhihu.com"),
    params: new Set(["s_r", "write"]),
  },
];

const compareString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isTrackingParam = (lowerKey: string, siteRule: SiteTrackingRule | undefined): boolean =>
  GLOBAL_EXACT.has(lowerKey) ||
  GLOBAL_PREFIXES.some(prefix => lowerKey.startsWith(prefix)) ||
  Boolean(siteRule?.params.has(lowerKey));

/** 解析并返回规范化页面键及被忽略的追踪参数；非 http(s) 或超长地址返回 null */
export function inspectWebPageUrl(
  url: string,
  maxChars = DEFAULT_WEB_PAGE_URL_MAX_CHARS
): WebPageUrlInfo | null {
  if (typeof url !== "string" || url.length === 0 || url.length > maxChars) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const hashRemoved = parsed.hash.length > 0;
  const host = parsed.hostname.toLowerCase();
  const siteRule = SITE_RULES.find(rule => rule.match(host));

  const kept: Array<[string, string]> = [];
  const stripped: StrippedTrackingParam[] = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (isTrackingParam(key.toLowerCase(), siteRule)) {
      stripped.push({ key, value });
    } else {
      kept.push([key, value]);
    }
  }

  kept.sort((a, b) => compareString(a[0], b[0]) || compareString(a[1], b[1]));
  parsed.hash = "";
  parsed.search = "";
  for (const [key, value] of kept) {
    parsed.searchParams.append(key, value);
  }

  const canonical = parsed.toString();
  if (canonical.length > maxChars) return null;
  return { canonical, stripped, hashRemoved };
}

/** 规范化页面键：合法 http(s) 地址返回规范化结果，否则返回 null */
export function normalizeWebPageUrl(
  url: string,
  maxChars = DEFAULT_WEB_PAGE_URL_MAX_CHARS
): string | null {
  return inspectWebPageUrl(url, maxChars)?.canonical ?? null;
}
