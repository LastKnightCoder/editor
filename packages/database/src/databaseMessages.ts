import { createI18nRuntime, createLocaleStore, defineI18n } from "@tau/i18n";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import enUS from "./locales/en-US.json";

export const messages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});

export const standaloneRuntime = createI18nRuntime({ localeSource: createLocaleStore("zh-CN") });

export type DatabaseMessageKey = keyof typeof zhCN;

/** 词典翻译函数：只在渲染或动作闭包里调用；透传给纯函数（公式复述、校验文案） */
export type DatabaseT = (
  key: DatabaseMessageKey,
  values?: Record<string, string | number | boolean>
) => string;

/** 中文兜底翻译：渲染层之外的纯函数（日期展示等）缺省用它，宿主词典接入后由调用方透传 t */
export const databaseFallbackT: DatabaseT = (key, values) =>
  standaloneRuntime.get(messages).t(key, values);
