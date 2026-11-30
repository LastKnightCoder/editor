// @vitest-environment node
import { describe, expect, it } from "vitest";
import { normalizeChineseTranscript } from "../transcription-script";
import type { TranscriptionResult } from "../whisper-engine";

function transcript(texts: string[], language = "zh"): TranscriptionResult {
  const segments = texts.map((text, index) => ({
    text,
    start: index * 1000,
    end: (index + 1) * 1000,
  }));
  return {
    text: texts.join(""),
    language,
    languageProbability: 0.98,
    duration: texts.length,
    processingTime: 0.5,
    segments,
    wordSegments: segments.map(segment => ({ ...segment })),
  };
}

describe("中文转录字形", () => {
  it("跨字幕与词级边界转换时保留词义、时间轴和原始结果", async () => {
    const input = transcript(["乾", "隆年間的", "著作權與繁體視頻"]);
    input.text = input.segments.map(segment => segment.text).join(" ");
    const result = await normalizeChineseTranscript(input, "zh-CN");
    expect(result).toEqual({
      ...input,
      text: "乾 隆年间的 著作权与繁体视频",
      segments: [
        { text: "乾", start: 0, end: 1000 },
        { text: "隆年间的", start: 1000, end: 2000 },
        { text: "著作权与繁体视频", start: 2000, end: 3000 },
      ],
      wordSegments: [
        { text: "乾", start: 0, end: 1000 },
        { text: "隆年间的", start: 1000, end: 2000 },
        { text: "著作权与繁体视频", start: 2000, end: 3000 },
      ],
    });
    expect(input.segments.map(segment => segment.text)).toEqual([
      "乾",
      "隆年間的",
      "著作權與繁體視頻",
    ]);
  });

  it("补充平面汉字转换后不截断相邻字幕", async () => {
    const result = await normalizeChineseTranscript(transcript(["𡞵", "的繁體", "文字"]), "zh-CN");
    expect(result.text).toBe("㛟的繁体文字");
    expect(result.segments.map(segment => segment.text)).toEqual(["㛟", "的繁体", "文字"]);
    expect(result.wordSegments?.map(segment => segment.text).join("")).toBe(result.text);
  });

  it("繁体界面转换新结果，英文界面和非中文识别保留原文", async () => {
    const input = transcript(["这个视频", "的创业经验"]);
    const traditional = await normalizeChineseTranscript(input, "zh-TW");
    expect(traditional.text).toBe("這個視頻的創業經驗");
    expect(traditional.segments.map(segment => segment.text)).toEqual(["這個視頻", "的創業經驗"]);
    expect(await normalizeChineseTranscript(input, "en-US")).toEqual(input);
    const japanese = transcript(["図書館で中国語を勉強する"], "ja");
    expect(await normalizeChineseTranscript(japanese, "zh-CN")).toEqual(japanese);
  });
});
