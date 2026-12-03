import { useI18n, useI18nRuntime } from "@tau/i18n/react";
import {
  messages,
  standaloneRuntime,
  type DatabaseMessageKey,
  type DatabaseT,
} from "./databaseMessages";
export { databaseFallbackT, type DatabaseMessageKey, type DatabaseT } from "./databaseMessages";

export function useDatabaseI18n() {
  const inherited = useI18nRuntime();
  return useI18n(messages, inherited ?? standaloneRuntime);
}

const fallbackMessages: Record<string, string> = messages.resources["zh-CN"];
const hasMessage = (key: string): key is DatabaseMessageKey => Object.hasOwn(fallbackMessages, key);

/** 内置视图类型在注册表里以中文登记（数据）；渲染时优先词典投影，扩展视图回退注册值 */
export function viewTypeText(
  t: DatabaseT,
  type: string,
  field: "name" | "unavailable" | "columnLabel" | "columnPlaceholder",
  fallback: string
): string {
  const key = field === "name" ? `view.type.${type}.name` : `view.required.${type}.${field}`;
  return hasMessage(key) ? t(key) : fallback;
}

/** 内置字段类型的插件名同理：词典优先，扩展插件回退其注册名 */
export function pluginDisplayName(t: DatabaseT, type: string, fallback: string): string {
  const key = `plugin.${type}.name`;
  return hasMessage(key) ? t(key) : fallback;
}
