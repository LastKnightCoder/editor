import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import { mediaNoteMessages } from "./messages";
export function useMediaNoteI18n() {
  return useI18n(mediaNoteMessages, desktopI18n);
}
