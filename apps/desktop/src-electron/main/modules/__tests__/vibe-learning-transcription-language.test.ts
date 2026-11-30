import {
  localTranscriptionOptions,
  transcriptionDefaults,
} from "../../../../shared/local-transcription";
import { describe, expect, it, vi } from "vitest";
import { resolveVLOptimizationLanguage } from "../vibe-learning-transcription";
import { readTranscriptionOptimizationLocale } from "../../services/transcription-settings";
import {
  buildTranscriptionOptimizationSystemPrompt,
  buildTranscriptionOptimizationUserPrompt,
} from "@/constants/prompts/transcription-optimization";

const stored = vi.hoisted(() => ({ setting: "{}", systemLocale: "zh-CN" }));
vi.mock("electron", () => ({ app: { getLocale: () => stored.systemLocale } }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = async () => stored.setting;
  return { ...actual, readFile, default: { ...actual, readFile } };
});

describe("vibe-learning transcription language", () => {
  it.each([
    ["system", "zh-Hant-HK", "zh-TW"],
    ["system", "zh-SG", "zh-CN"],
    ["system", "en-GB", "en-US"],
    ["zh-TW", "en-US", "zh-TW"],
  ])("%s 与系统 %s 解析后，模型请求只要求目标语言 %s", async (preference, system, expected) => {
    stored.systemLocale = system;
    stored.setting = JSON.stringify({ language: preference });
    const locale = await readTranscriptionOptimizationLocale();
    expect(locale).toBe(expected);
    const words = [{ text: "source transcript", start: 1000, end: 2000 }];
    const systemPrompt = buildTranscriptionOptimizationSystemPrompt(locale);
    const userPrompt = buildTranscriptionOptimizationUserPrompt(words, "en", locale);
    expect(systemPrompt).toContain(`（${expected}）`);
    expect(userPrompt).toContain(`（${expected}）`);
    expect(userPrompt).toContain("00:01.000:source transcript");
    expect(systemPrompt).not.toContain("如果原文是中文繁体，请转换为简体中文输出");
  });

  it("关闭翻译后不向 AI 指定界面语言，原始识别语言仍自动检测", async () => {
    stored.setting = JSON.stringify({
      language: "zh-CN",
      transcription: { translateToInterfaceLanguage: false },
    });
    const locale = await readTranscriptionOptimizationLocale();
    expect(locale).toBeNull();
    const userPrompt = buildTranscriptionOptimizationUserPrompt(
      [{ text: "source transcript", start: 1000, end: 2000 }],
      "en",
      locale
    );
    expect(userPrompt).toContain("保留原文语言和书写形式，不进行翻译");
    expect(userPrompt).toContain("00:01.000:source transcript");
    expect(localTranscriptionOptions(transcriptionDefaults()).language).toBe("auto");
  });

  it("未解析的系统偏好不能直接成为模型输出语言", () => {
    expect(() => buildTranscriptionOptimizationSystemPrompt("system")).toThrow();
    expect(() => buildTranscriptionOptimizationUserPrompt([], "zh", "system")).toThrow();
  });

  it("应使用自动识别语言而非固定中文", () => {
    const options = localTranscriptionOptions(
      transcriptionDefaults({}, { segmentationLevel: "word", useLLMOptimization: true })
    );
    expect(options.language).toBe("auto");
    expect(options.sentenceLevel).toBe(false);
    expect(options.useLLMOptimization).toBe(true);
  });

  it("纯文字任务忽略保存的字幕偏好，切回字幕仍可取词级时间进行 AI 断句", () => {
    const selection = transcriptionDefaults({ engine: "qwen", optimize: true, keepWords: false });
    expect(localTranscriptionOptions({ ...selection, output: "text" })).toMatchObject({
      useLLMOptimization: false,
      wordTimestamps: false,
    });
    expect(localTranscriptionOptions(selection)).toMatchObject({
      useLLMOptimization: true,
      wordTimestamps: true,
    });
  });

  it("应优先使用转录结果语言做 LLM 优化", () => {
    expect(resolveVLOptimizationLanguage("en")).toBe("en");
    expect(resolveVLOptimizationLanguage("zh-CN")).toBe("zh");
    expect(resolveVLOptimizationLanguage(undefined)).toBe("zh");
  });
});
