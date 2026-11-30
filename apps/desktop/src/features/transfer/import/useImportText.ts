import { useMemo } from "react";
import { useImportI18n } from "../i18n-import";
import type { Destination } from "./importFlow";

type ImportKey = Parameters<ReturnType<typeof useImportI18n>["t"]>[0];

/** 导入窗口共用的计数与去向文案：数字按语言分组，复数交给词典 */
export function useImportText() {
  const { t, locale } = useImportI18n();
  return useMemo(() => {
    const number = (value: number) => value.toLocaleString(locale);
    const count = (key: ImportKey, value: number, extra: Record<string, string | number> = {}) =>
      t(key, { count: value, amount: number(value), ...extra });
    const destination = (value: Destination) =>
      value.kind === "new-project"
        ? t("dest.newProjectNamed", { title: value.title.trim() || "…" })
        : value.kind === "existing-project"
          ? value.projectTitle
            ? value.parentTitle
              ? t("dest.projectAt", { title: value.projectTitle, parent: value.parentTitle })
              : t("dest.projectNamed", { title: value.projectTitle })
            : t("dest.currentProject")
          : t(value.kind === "article" ? "dest.article" : "dest.card");
    const docs = (value: number, kind: Destination["kind"]) =>
      count(kind === "card" ? "count.cards" : "count.docs", value);
    const list = (items: readonly string[]) => new Intl.ListFormat(locale).format(items);
    return { t, locale, number, count, destination, docs, list };
  }, [t, locale]);
}

export type ImportText = ReturnType<typeof useImportText>;
