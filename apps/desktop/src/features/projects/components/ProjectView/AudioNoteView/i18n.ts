import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import { projectAudioMessages } from "./messages";
export function useProjectAudioI18n() {
  return useI18n(projectAudioMessages, desktopI18n);
}
