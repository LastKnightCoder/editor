import { defineI18n } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import zhCN from "./locales/model-storage.zh-CN.json";
import zhTW from "./locales/model-storage.zh-TW.json";
import enUS from "./locales/model-storage.en-US.json";

const messages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});
export const modelStorageText = desktopI18n.get(messages).t;
export const useModelStorageI18n = () => useI18n(messages, desktopI18n);
