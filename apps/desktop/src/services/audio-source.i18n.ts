import { useI18n } from "@tau/i18n/react";
import { desktopI18n } from "@/app/i18n/runtime";
import { VideoHostFailure } from "../../shared/video-host-failure";
import { videoHostFailureText } from "./video-host-failure.binding";
import { audioSourceMessages } from "./audio-source.messages";

export function useAudioSourceI18n() {
  return useI18n(audioSourceMessages, desktopI18n);
}

export const audioSourceT = desktopI18n.get(audioSourceMessages).t;

type SelectionCode = "empty" | "invalid" | "otherProvider" | "unsupported" | "resolve";

/** 添加音频时的输入与识别失败，文案按当前语言渲染。 */
export class AudioSelectionFailure extends Error {
  constructor(
    readonly code: SelectionCode,
    readonly params: { provider?: string } = {},
    options?: ErrorOptions
  ) {
    super(code, options);
    this.name = "AudioSelectionFailure";
  }
}

export function audioSourceFailureText(error: unknown): string {
  if (error instanceof AudioSelectionFailure)
    return audioSourceT(`failure.${error.code}`, error.params);
  if (error instanceof VideoHostFailure && error.code) return videoHostFailureText(error);
  return error instanceof Error ? error.message : String(error);
}
