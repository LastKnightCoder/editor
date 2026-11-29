/**
 * 「缺少前置条件」的统一出口：提示里的动作直接把用户带到设置里能解决问题的那一行，
 * 条件满足后设置页头的回执可以一键回到原来的事。
 */

import {
  asrAssetFocus,
  llmFeatureFocus,
  useSettingsStore,
  type SettingsArrival,
} from "@/app/settingsStore";
import { appTranslator } from "@/app/i18n/messages";
import type { ISetting } from "@/stores/useSettingStore";
import { getModels, getPrograms } from "@/commands/model-downloader";
import { isMac } from "@/platform";
import { requiredModels, type LocalTranscriptionSelection } from "../../shared/local-transcription";

export type LlmFeature = keyof ISetting["llmUsageSettings"];

type ArrivalText = Pick<SettingsArrival, "reason" | "readyText" | "resumeLabel" | "resume">;

/** 跳到 大语言模型 › 功能分配 的对应功能行 */
export function openLlmAssignment(feature: LlmFeature, arrival: ArrivalText = {}) {
  const focus = llmFeatureFocus(feature);
  useSettingsStore.getState().openSettingsAt({
    section: "llm",
    llmTab: "assignment",
    focus,
    pending: [focus],
    reason: arrival.reason ?? appTranslator.t("prerequisite.llmReason"),
    readyText: arrival.readyText ?? appTranslator.t("prerequisite.llmReady"),
    resumeLabel: arrival.resumeLabel,
    resume: arrival.resume,
  });
}

/** 跳到 语音 › 转录 并定位第一个缺失的本地模型或程序 */
export function openAsrAssets(missing: readonly string[], arrival: ArrivalText = {}) {
  const pending = missing.map(asrAssetFocus);
  useSettingsStore.getState().openSettingsAt({
    section: "voice",
    voiceTab: "transcription",
    focus: pending[0],
    pending,
    reason: arrival.reason ?? appTranslator.t("prerequisite.asrReason"),
    readyText: arrival.readyText ?? appTranslator.t("prerequisite.asrReady"),
    resumeLabel: arrival.resumeLabel,
    resume: arrival.resume,
  });
}

/** Whisper 转录程序任选其一即可，整组作为一个条件 */
export const ASR_PROGRAM_ASSET = "program";

/** 当前选择下还没下载的本地转录资源；列表取不到时返回空 */
export async function missingAsrAssets(selection: LocalTranscriptionSelection) {
  const [catalog, programs] = await Promise.all([
    getModels().catch(() => undefined),
    !isMac && selection.engine === "whisper" ? getPrograms().catch(() => undefined) : undefined,
  ]);
  const models = catalog?.success ? (catalog.data ?? []) : [];
  const missing = requiredModels(selection, models).filter(
    id => !models.some(model => model.name === id && model.downloaded)
  );
  if (programs?.success && !programs.data?.some(program => program.downloaded))
    missing.unshift(ASR_PROGRAM_ASSET);
  return missing;
}

/** toast 的单个文字动作：去配置某个功能的模型 */
export function configureLlmAction(feature: LlmFeature, arrival?: ArrivalText) {
  return {
    label: appTranslator.t("prerequisite.configure"),
    onClick: () => openLlmAssignment(feature, arrival),
  };
}
