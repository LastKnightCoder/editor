import { defineI18n } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import zhCN from "./locales/data-table.zh-CN.json";
import zhTW from "./locales/data-table.zh-TW.json";
import enUS from "./locales/data-table.en-US.json";

export const dataTableToolMessages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});

export function useDataTableToolI18n() {
  return useI18n(dataTableToolMessages, desktopI18n);
}
