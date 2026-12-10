/**
 * TXT AI 智能分章服务：
 * - 复用桌面端默认对话模型（resolveDefaultChatModel）与单发通道（piAiSingleShot），不污染对话历史；
 * - 输入样本经 sampleTxtForAi 严格截断至 ≤ 3,600 字，追问只附上一版短规则与命中摘要，杜绝撑爆上下文；
 * - 输出严格解析为结构化 JSON 并经 compileSafeChapterRegex 安全校验，防 ReDoS 或非法正则。
 */

import {
  compileSafeChapterRegex,
  normalizeTxtParseOptions,
  sampleTxtForAi,
  type TxtParseOptions,
} from "@tau/epub-engine";
import { piAiCancel, piAiSingleShot } from "@/commands/piAi";
import { piTextOf } from "@/services/piLLM";
import { normalizeThinkTaggedText } from "@/utils/thinkTagNormalizer";
import { resolveDefaultChatModel } from "@/features/pdfs/reader/pdfQuickAi";

export interface PreviousSplitAttemptSummary {
  pattern: string;
  chapterCount: number;
  matchedByRule: boolean;
  sampleTitles: string[];
}

export interface GenerateTxtSplitRuleParams {
  fileName: string;
  text: string;
  encoding: TxtParseOptions["encoding"];
  userPrompt?: string;
  previous?: PreviousSplitAttemptSummary | null;
  mainDbName: string;
  signal?: AbortSignal;
}

export interface GenerateTxtSplitRuleResult {
  ok: boolean;
  aborted?: boolean;
  options?: TxtParseOptions;
  explanation?: string;
  modelLabel?: string;
  error?: string;
}

const SYSTEM_PROMPT = [
  "你是专业的中文/英文电子书 TXT 分章规则分析助手。",
  "你会收到一份严格裁剪过的 TXT 样本（书首片段 + 全书前中后疑似标题短行抽样 + 书末片段），以及用户的可选分章要求。",
  "请仅返回一个合法的 JSON 对象（不要用 markdown 代码块外的多余解释），字段如下：",
  '- chapterPattern: string，JavaScript 正则表达式安全子集（不含前后斜杠，运行时按逐行匹配、忽略大小写；尽量以 ^\\s* 开头；若该文本确无明显章节标题或用户要求纯按字数切分，则填空字符串 ""）',
  "- maxHeadingLength: number，标题行最大字数（12~100，通常 40~60，防长正文误匹配）",
  "- maxChapterChars: number，无匹配或超长章节时的字数切分参考值（2000~50000，通常 15000~20000）",
  "- skipLeadingToc: boolean，如果样本开头存在连续多行目录清单（如「目录」后紧跟一串标题行），设为 true，否则 false",
  "- ruleLabel: string，简短规则名（≤ 18 字，如「按【年份】与 === 抬头分章」）",
  "- explanation: string，一句简洁中文说明识别依据与处理方式（≤ 80 字）",
  "仅使用字符类、普通分组、交替和量词；禁止环视、反向引用和超过 120 的重复次数。",
].join("\n");

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const tryParse = (str: string) => {
    try {
      const parsed = JSON.parse(str) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(cleaned);
  if (direct) return direct;
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return tryParse(cleaned.slice(start, end + 1));
  }
  return null;
}

function stripRegexSlashes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("/")) {
    const lastSlash = trimmed.lastIndexOf("/");
    if (lastSlash > 0 && /^[gimsuy]*$/.test(trimmed.slice(lastSlash + 1))) {
      return trimmed.slice(1, lastSlash);
    }
  }
  return trimmed;
}

export async function generateTxtSplitRuleWithAi(
  params: GenerateTxtSplitRuleParams
): Promise<GenerateTxtSplitRuleResult> {
  if (params.signal?.aborted) return { ok: false, aborted: true };

  let model: ReturnType<typeof resolveDefaultChatModel>;
  try {
    model = resolveDefaultChatModel();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "请先在设置中配置默认 AI 对话模型",
    };
  }

  const sample = sampleTxtForAi(params.text);
  const fileName = params.fileName.slice(0, 160);
  const promptParts = [`文件名：${fileName}`, sample.formattedPromptSample];

  if (params.previous) {
    const titles = params.previous.sampleTitles
      .slice(0, 5)
      .map(title => title.slice(0, 120))
      .join(" / ");
    promptParts.push(
      `\n[上一轮规则摘要] 正则=${JSON.stringify(params.previous.pattern.slice(0, 500))}，命中=${params.previous.matchedByRule ? "是" : "否"}，共 ${Math.min(100_000, Math.max(0, Math.floor(params.previous.chapterCount) || 0))} 章${titles ? `（前几章：${titles}）` : ""}`
    );
  }

  const userDirective = params.userPrompt?.trim().slice(0, 320);
  if (userDirective) {
    promptParts.push(`\n[用户分章要求]\n${userDirective}`);
  } else {
    promptParts.push(
      "\n[任务]\n请阅读以上样本，自动判断最合适的章节标题格式并生成 JSON 分章规则；若确无规律章节标题，则令 chapterPattern 为空字符串按段落切分。"
    );
  }

  const requestId = crypto.randomUUID();
  const controller = new AbortController();
  const onAbort = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    void piAiCancel(requestId).catch(() => undefined);
  };
  params.signal?.addEventListener("abort", onAbort, { once: true });
  if (params.signal?.aborted) onAbort();

  try {
    const outcome = await piAiSingleShot(
      {
        providerId: model.providerId,
        modelId: model.modelId,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: promptParts.join("\n").slice(0, 6000) }],
        ...(model.thinkingLevel ? { thinking: model.thinkingLevel } : {}),
        source: {
          feature: "chat",
          entityId: `ebook-txt-split:${requestId}`,
          library: params.mainDbName,
        },
      },
      () => undefined,
      requestId,
      controller.signal
    );

    if (controller.signal.aborted || outcome.aborted) {
      return { ok: false, aborted: true, modelLabel: model.modelLabel };
    }
    if (!outcome.ok || !outcome.message) {
      return {
        ok: false,
        modelLabel: model.modelLabel,
        error: outcome.error || "AI 生成分章规则失败",
      };
    }

    const rawText = normalizeThinkTaggedText(piTextOf(outcome.message)).content;
    if (rawText.length > 16_000) return { ok: false, error: "AI 返回的规则过长，请重试" };
    const json = extractJsonObject(rawText);
    if (!json) {
      return {
        ok: false,
        modelLabel: model.modelLabel,
        error: "AI 返回内容未能解析为有效规则，请重试或补充描述",
      };
    }

    const rawPattern =
      typeof json.chapterPattern === "string" ? stripRegexSlashes(json.chapterPattern) : "";
    const { error: regexError } = compileSafeChapterRegex(rawPattern);
    if (regexError) {
      return {
        ok: false,
        modelLabel: model.modelLabel,
        error: `AI 生成的正则未通过安全校验：${regexError}`,
      };
    }

    const ruleLabel =
      typeof json.ruleLabel === "string" && json.ruleLabel.trim()
        ? `AI · ${json.ruleLabel.trim().replace(/^AI\s*[·:]\s*/i, "")}`
        : userDirective
          ? `AI · ${userDirective.slice(0, 14)}`
          : "AI · 自动识别";
    const explanation =
      typeof json.explanation === "string" && json.explanation.trim()
        ? json.explanation.trim().slice(0, 240)
        : rawPattern
          ? "已根据全书样本生成逐行章节匹配规则"
          : "未检测到明显标题规律，已按段落边界匀速切分";

    const options = normalizeTxtParseOptions({
      encoding: params.encoding,
      chapterPattern: rawPattern,
      maxHeadingLength:
        typeof json.maxHeadingLength === "number" ? json.maxHeadingLength : undefined,
      maxChapterChars: typeof json.maxChapterChars === "number" ? json.maxChapterChars : undefined,
      skipLeadingToc: Boolean(json.skipLeadingToc),
      ruleLabel,
      ruleExplanation: explanation,
    });

    return {
      ok: true,
      options,
      explanation,
      modelLabel: model.modelLabel,
    };
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, aborted: true };
    return {
      ok: false,
      modelLabel: model.modelLabel,
      error: error instanceof Error ? error.message : "AI 生成分章规则失败",
    };
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
  }
}
