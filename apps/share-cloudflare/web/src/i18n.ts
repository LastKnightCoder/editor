import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import enUS from "./locales/en-US.json";

export type MessageKey = keyof typeof zhCN;
type Messages = Record<MessageKey, string>;

const resources: Record<string, Messages> = { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS };

/** 页面语言跟随访客浏览器；分享页没有语言切换入口。 */
export function detectLocale(languages: readonly string[]): string {
  for (const raw of languages) {
    const tag = raw.toLowerCase();
    if (/^zh-(tw|hk|mo|hant)/.test(tag)) return "zh-TW";
    if (tag.startsWith("zh")) return "zh-CN";
    if (tag.startsWith("en")) return "en-US";
  }
  return "en-US";
}

export const locale = detectLocale(
  typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language])
);
const messages = resources[locale] ?? zhCN;

export function t(key: MessageKey, vars?: Record<string, string>): string {
  const template = messages[key] ?? zhCN[key];
  return vars
    ? template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars[name] ?? "")
    : template;
}
