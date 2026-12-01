import { defineI18n } from "@tau/i18n";
import zhCN from "./locales/audio-source.zh-CN.json";
import zhTW from "./locales/audio-source.zh-TW.json";
import enUS from "./locales/audio-source.en-US.json";
export const audioSourceMessages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});
