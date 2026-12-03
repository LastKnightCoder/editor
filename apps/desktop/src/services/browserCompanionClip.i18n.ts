import { defineI18n } from "@tau/i18n";
import { desktopI18n } from "@/app/i18n/runtime";
import zhCN from "./locales/browserCompanionClip.zh-CN.json";
import zhTW from "./locales/browserCompanionClip.zh-TW.json";
import enUS from "./locales/browserCompanionClip.en-US.json";
const messages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});
export const clipText = desktopI18n.get(messages).t;
