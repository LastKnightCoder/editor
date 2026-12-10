import { defineI18n } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import { desktopI18n as runtime } from "@/app/i18n/runtime";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import enUS from "./locales/en-US.json";

export const ebookMessages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});

export const ebookTranslator = runtime.get(ebookMessages);
export const ebookText = ebookTranslator.t;

export function useEbookI18n() {
  return useI18n(ebookMessages, runtime);
}

export function ebookDisplayTitle(book: { title?: string | null; fileName: string }): string {
  const explicit = book.title?.trim();
  if (explicit) return explicit;
  return (
    book.fileName.replace(/\.(epub|mobi|azw3|fb2|cbz|txt)$/i, "").trim() ||
    book.fileName ||
    ebookText("fallback.title")
  );
}
