import { defineI18n } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import zhCN from "./locales/insight-actions.zh-CN.json";
import zhTW from "./locales/insight-actions.zh-TW.json";
import enUS from "./locales/insight-actions.en-US.json";
export const insightActionsMessages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});
export const insightActionText = desktopI18n.get(insightActionsMessages).t;
export const useInsightActionsI18n = () => useI18n(insightActionsMessages, desktopI18n);
