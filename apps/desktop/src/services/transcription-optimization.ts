import { throttle } from "lodash";
import { piStreamText } from "@/services/piLLM";
import {
  buildTranscriptionOptimizationSystemPrompt,
  buildTranscriptionOptimizationUserPrompt,
} from "@/constants/prompts/transcription-optimization";
import { Role } from "@/constants";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import useSettingStore from "@/stores/useSettingStore";
import type { LLMProviderSetting, LLMModelSetting, PiThinkingLevel } from "@/types/pi-llm";
import type { RequestMessage } from "@/types";

interface TranscriptSegment {
  text: string;
  start: number;
  end: number;
}

// 流式阶段的 segment，end 可能为 null（等待下一句确定）
export interface StreamingTranscriptSegment {
  text: string;
  start: number;
  end: number | null;
  status: "pending" | "confirmed";
}

/**
 * 增量解析器 - 处理流式数据的逐行解析
 */
class IncrementalTranscriptParser {
  private pendingBuffer = "";
  private parsedSegments: Array<{ text: string; start: number }> = [];

  /**
   * 处理新数据块
   * @param newChunk 新的文本块
   * @returns 新解析的 segments
   */
  processChunk(newChunk: string): Array<{ text: string; start: number }> {
    const combined = this.pendingBuffer + newChunk;
    const lines = combined.split("\n");

    // 最后一段可能不完整，保留到 buffer
    this.pendingBuffer = lines.pop() || "";

    const newSegments: Array<{ text: string; start: number }> = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const parsed = this.parseLine(trimmed);
      if (parsed) {
        this.parsedSegments.push(parsed);
        newSegments.push(parsed);
      }
    }

    return newSegments;
  }

  /**
   * 解析单行 "MM:SS.mmm:文本"
   */
  private parseLine(line: string): { text: string; start: number } | null {
    // 查找第一个冒号（时间戳中的冒号）
    const firstColonIndex = line.indexOf(":");
    if (firstColonIndex === -1) return null;

    // 查找第二个冒号（时间戳和文本之间）
    const secondColonIndex = line.indexOf(":", firstColonIndex + 1);
    if (secondColonIndex === -1) return null;

    const timeStr = line.substring(0, secondColonIndex);
    const text = line.substring(secondColonIndex + 1).trim();

    if (!text) return null;

    const start = this.parseTime(timeStr);
    if (start === null) return null;

    return { text, start };
  }

  /**
   * 解析时间字符串 "MM:SS.mmm" 为毫秒
   */
  private parseTime(timeStr: string): number | null {
    const match = timeStr.match(/^(\d{2}):(\d{2})\.(\d{3})$/);
    if (!match) return null;

    const minutes = parseInt(match[1], 10);
    const seconds = parseInt(match[2], 10);
    const milliseconds = parseInt(match[3], 10);

    return minutes * 60 * 1000 + seconds * 1000 + milliseconds;
  }

  /**
   * 流结束时处理剩余缓冲
   */
  finalize(): Array<{ text: string; start: number }> {
    if (this.pendingBuffer.trim()) {
      const parsed = this.parseLine(this.pendingBuffer.trim());
      if (parsed) {
        this.parsedSegments.push(parsed);
        return [parsed];
      }
    }
    return [];
  }

  /**
   * 获取所有已解析的 segments
   */
  getAllSegments(): Array<{ text: string; start: number }> {
    return [...this.parsedSegments];
  }

  /**
   * 重置解析器状态
   */
  reset(): void {
    this.pendingBuffer = "";
    this.parsedSegments = [];
  }
}

/**
 * 计算流式 segments 的结束时间
 * @param segments 已解析的 segments（只有 start）
 */
function calculateStreamingEndTimes(
  segments: Array<{ text: string; start: number }>
): StreamingTranscriptSegment[] {
  const result: StreamingTranscriptSegment[] = [];

  for (let i = 0; i < segments.length; i++) {
    const current = segments[i];
    const isLast = i === segments.length - 1;

    let end: number | null;
    let status: "pending" | "confirmed";

    if (!isLast) {
      // 非最后一句：使用下一句的 start - 1ms
      end = segments[i + 1].start - 1;
      status = "confirmed";
    } else {
      // 最后一句：流式阶段 end 为 null
      end = null;
      status = "pending";
    }

    result.push({
      text: current.text,
      start: current.start,
      end,
      status,
    });
  }

  return result;
}

/**
 * 最终化 segments，计算所有结束时间
 */
function finalizeSegments(
  segments: Array<{ text: string; start: number }>,
  originalSegments: TranscriptSegment[]
): TranscriptSegment[] {
  if (segments.length === 0) return [];

  const lastOriginalEnd = originalSegments[originalSegments.length - 1].end;
  const result: TranscriptSegment[] = [];

  for (let i = 0; i < segments.length; i++) {
    const current = segments[i];
    const isLast = i === segments.length - 1;

    let end: number;
    if (isLast) {
      end = lastOriginalEnd;
    } else {
      end = segments[i + 1].start - 1;
    }

    result.push({
      text: current.text,
      start: current.start,
      end,
    });
  }

  return result;
}

export interface TranscriptionOptimizationConfig {
  provider: LLMProviderSetting | null;
  model: LLMModelSetting | null;
  thinkingLevel?: PiThinkingLevel;
}

export async function optimizeTranscription(
  { provider, model, thinkingLevel }: TranscriptionOptimizationConfig,
  wordSegments: TranscriptSegment[],
  language: string,
  signal: AbortSignal,
  onSegments: (segments: StreamingTranscriptSegment[]) => void
): Promise<{ segments: TranscriptSegment[]; error?: Error } | null> {
  signal.throwIfAborted();
  if (!provider || !model)
    return { segments: wordSegments, error: new Error("未配置转录优化模型") };
  if (!wordSegments.length) return { segments: [] };
  const parser = new IncrementalTranscriptParser();
  const translateToInterfaceLanguage =
    useSettingStore.getState().setting.transcription.translateToInterfaceLanguage ?? true;
  const outputLocale = translateToInterfaceLanguage ? desktopLocaleSource.getSnapshot() : null;
  const messages: RequestMessage[] = [
    {
      role: Role.System,
      content: [{ type: "text", text: buildTranscriptionOptimizationSystemPrompt(outputLocale) }],
    },
    {
      role: Role.User,
      content: [
        {
          type: "text",
          text: buildTranscriptionOptimizationUserPrompt(wordSegments, language, outputLocale),
        },
      ],
    },
  ];
  const report = throttle(onSegments, 100);
  const handle = piStreamText(
    {
      provider,
      model,
      ...(thinkingLevel ? { thinking: thinkingLevel } : {}),
      messages,
      source: { feature: "transcriptionOptimization" },
    },
    ({ text }) => {
      if (signal.aborted) return;
      parser.reset();
      parser.processChunk(text);
      report(calculateStreamingEndTimes(parser.getAllSegments()));
    }
  );
  const cancel = () => handle.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    const result = await handle.result;
    if (signal.aborted || result.aborted) return null;
    report.flush();
    if (result.ok) {
      parser.reset();
      parser.processChunk(result.text);
      parser.finalize();
    }
    const parsed = parser.getAllSegments();
    onSegments(calculateStreamingEndTimes(parsed));
    return {
      segments: parsed.length ? finalizeSegments(parsed, wordSegments) : wordSegments,
      ...(!result.ok ? { error: new Error(result.error ?? "模型请求失败") } : {}),
    };
  } finally {
    signal.removeEventListener("abort", cancel);
    report.cancel();
  }
}
