import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import { VideoCacheFailure } from "../../shared/video-cache-failure";
import { VideoHostFailure } from "../../shared/video-host-failure";
import { videoCacheFailureText } from "./video-cache-failure.binding";
import { videoHostFailureText } from "./video-host-failure.binding";
import { audioSourceMessages } from "./audio-source.messages";

export function useAudioSourceI18n() {
  return useI18n(audioSourceMessages, desktopI18n);
}

export const audioSourceT = desktopI18n.get(audioSourceMessages).t;

export function audioSourceFailureText(error: unknown): string {
  if (error instanceof VideoHostFailure && error.code) return videoHostFailureText(error);
  if (error instanceof VideoCacheFailure) return videoCacheFailureText(error);
  return error instanceof Error ? error.message : String(error);
}
