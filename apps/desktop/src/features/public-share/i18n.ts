import { defineI18n } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import enUS from "./locales/en-US.json";

export const publicShareMessages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});
export type PublicShareMessageKey = Parameters<typeof publicShareMessages.ref>[0];
export const publicShareTranslator = desktopI18n.get(publicShareMessages);
export type PublicShareT = typeof publicShareTranslator.t;
export function usePublicShareI18n() {
  return useI18n(publicShareMessages, desktopI18n);
}
