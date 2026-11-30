import { readFile } from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { resolveAppLocale } from "@tau/shared/language";
import PathUtil from "../utils/PathUtil";
import {
  localTranscriptionOptions,
  transcriptionDefaults,
} from "../../../shared/local-transcription";
import { resolveUsageSlot, type SettingForLlmSlots } from "../modules/llm-usage-slot";

interface StoredSettings extends SettingForLlmSlots {
  language?: unknown;
  transcription?: Parameters<typeof transcriptionDefaults>[0] & {
    translateToInterfaceLanguage?: boolean;
  };
  misc?: { transcription?: Parameters<typeof transcriptionDefaults>[1] };
}

async function readStoredSettings(): Promise<StoredSettings> {
  try {
    return JSON.parse(await readFile(path.join(PathUtil.getAppDir(), "setting.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {};
  }
}

export async function readTranscriptionLocale() {
  const setting = await readStoredSettings();
  return resolveAppLocale(setting.language, app.getLocale());
}

export async function readTranscriptionOptimizationLocale(): Promise<string | null> {
  const setting = await readStoredSettings();
  return setting.transcription?.translateToInterfaceLanguage === false
    ? null
    : resolveAppLocale(setting.language, app.getLocale());
}

export async function readTranscriptionSettings() {
  const setting = await readStoredSettings();
  const selection = transcriptionDefaults(setting.transcription, setting.misc?.transcription);
  const options = localTranscriptionOptions(selection);
  const llm = options.useLLMOptimization
    ? resolveUsageSlot(setting, "transcriptionOptimization")
    : null;
  return { options, llm };
}
