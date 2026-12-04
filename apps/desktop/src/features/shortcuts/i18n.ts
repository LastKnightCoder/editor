import { defineI18n, type TranslationValues } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import enUS from "./locales/en-US.json";

export const shortcutsMessages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});

export type ShortcutsMessageKey = Parameters<typeof shortcutsMessages.ref>[0];

export type ShortcutsLocale = {
  locale: string;
  t: (key: ShortcutsMessageKey, values?: TranslationValues) => string;
};

export const shortcutsTranslator = desktopI18n.get(shortcutsMessages);

export function useShortcutsI18n() {
  return useI18n(shortcutsMessages, desktopI18n);
}
