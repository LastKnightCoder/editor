import { FlashcardError } from "./errors";
import type { PluginFlashcardDraft } from "@tau/plugins";
import { assertContentNodes } from "@tau/plugins/content-input";
import { parseClozeTextSegments } from "@tau/shared/flashcard-cloze";
import { type AiFlashcardGenerationOptions } from "@tau/shared/flashcard-generation";
import type { Descendant } from "slate";
import { genId } from "./cardDraft";

export type MobileFlashcardDraft = PluginFlashcardDraft & {
  reversible?: boolean;
};

export const FLASHCARD_GENERATION_PROMPT = `你是一位专业的教育内容设计师。根据用户提供的资料生成 3–10 张用于间隔重复学习的闪卡。
每张卡聚焦一个知识点，题目必须独立完整，不使用“根据原文”等指代，答案以资料为依据，不能编造。
尽量混合使用以下题型：
- qa：问答题，data.answer 为非空参考答案（若概念适合正反互考可额外加 "reversible":true）。
- boolean：判断题，data.booleanAnswer 为布尔值。
- single-choice：单选题，data.options 至少两个选项且恰好一个正确。
- multiple-choice：多选题，data.options 至少两个选项且至少两个正确。
- cloze：填空题，在 prompt 中用 {{c1::答案}} / {{c2::答案}}（或 {{blank:答案}}）标记填空，同一句有多个独立考点可用 c1/c2 分组。
选项格式为 {"id":"1","label":"选项内容","isCorrect":true}，同题选项 id 不重复；选项文本不要自带「A.」「B.」前缀，也不要使用「以上皆是」「以上都不对」「A 和 B」等依赖顺序的表述。
只输出 JSON 数组，每项格式如下，不要包含解释或 Markdown 围栏：
{"type":"qa","prompt":"题干文本","detail":"背面补充，可为空","difficulty":"standard","tags":[],"data":{"answer":"参考答案","hint":"提示，可为空","explanation":"解析，可为空"}}
difficulty 只允许 foundation、standard、advanced。prompt 和 detail 使用字符串，tags 为字符串数组。`;

export function buildMobileFlashcardPrompt(options?: AiFlashcardGenerationOptions): string {
  if (!options) return FLASHCARD_GENERATION_PROMPT;
  const countGuide =
    options.granularity === "concise"
      ? "3–5 张（精简聚焦最核心概念）"
      : options.granularity === "deep"
        ? "10–15 张（深度覆盖关键细节与边界条件）"
        : "6–10 张（标准覆盖主要知识点）";
  const typeLabels: Record<string, string> = {
    qa: "qa（问答题）",
    cloze: "cloze（分组填空，用 {{c1::答案}} / {{c2::答案}} 标空）",
    reversible: 'qa 且带 "reversible":true（正反双向联卡，适合术语/定义互考）',
    "single-choice": "single-choice（单选题）",
    "multiple-choice": "multiple-choice（多选题）",
    boolean: "boolean（判断题）",
  };
  const wantedTypes =
    options.types && options.types.length > 0
      ? options.types.map(t => typeLabels[t] ?? t).join("、")
      : "混合题型";
  const styleGuide =
    options.style === "contrast"
      ? "偏重概念辨析、异同对比与常见误区"
      : options.style === "exam"
        ? "偏重高频考点、易错点与核心结论"
        : options.style === "formula"
          ? "偏重记忆锚点、公式步骤与关键条件"
          : "偏重原理推导、因果机制与为什么";
  const extra = options.extraInstruction?.trim();

  return [
    FLASHCARD_GENERATION_PROMPT,
    `\n【本次生成约束】`,
    `- 数量目标：${countGuide}`,
    `- 优先题型：${wantedTypes}`,
    `- 出题侧重：${styleGuide}`,
    ...(extra ? [`- 用户补充要求：${extra}`] : []),
  ].join("\n");
}

function promptNodes(text: string, cloze = false): Descendant[] {
  return text.split("\n").map(line => {
    const children: Extract<Descendant, { type: "paragraph" }>["children"] = [];
    if (cloze) {
      const segments = parseClozeTextSegments(line);
      if (segments.length === 0) {
        children.push({ type: "formatted", text: "" });
      } else {
        for (const seg of segments) {
          if (seg.kind === "text") {
            children.push({ type: "formatted", text: seg.text });
          } else {
            const answer = (seg.answer ?? seg.text).trim();
            children.push({
              type: "flashcard-blank",
              blankId: genId(),
              answer,
              placeholder: seg.placeholder ?? "",
              alternativeAnswers: [],
              group: seg.group ?? 1,
              children: [{ type: "formatted", text: answer }],
            });
          }
        }
      }
      if (children.length === 0 || children[0].type !== "formatted") {
        children.unshift({ type: "formatted", text: "" });
      }
      if (children[children.length - 1].type !== "formatted") {
        children.push({ type: "formatted", text: "" });
      }
    } else {
      children.push({ type: "formatted", text: line });
    }
    return { type: "paragraph", children };
  });
}

/** 模型输出先转为宿主节点，调用方再按保存协议校验整批草稿。 */
export function parseMobileFlashcardResponse(text: string): MobileFlashcardDraft[] {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const parsed: unknown = JSON.parse(cleaned);
  if (!Array.isArray(parsed) || !parsed.length)
    throw new FlashcardError(
      "模型未返回有效的闪卡数组",
      "ui.theModelDidNotReturnAValidFlashcardArray"
    );
  return parsed.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new FlashcardError("闪卡结果格式无效", "ui.invalidFlashcardResultFormat");
    const card = value as Omit<PluginFlashcardDraft, "prompt" | "detail"> & {
      prompt: unknown;
      detail?: unknown;
      reversible?: unknown;
    };
    const prompt =
      typeof card.prompt === "string"
        ? promptNodes(card.prompt, card.type === "cloze")
        : card.prompt;
    const detail = typeof card.detail === "string" ? promptNodes(card.detail) : card.detail;
    assertContentNodes(prompt);
    if (detail !== undefined) assertContentNodes(detail);
    return {
      type: card.type,
      prompt,
      detail,
      data: card.data,
      difficulty: card.difficulty ?? "standard",
      tags: card.tags ?? [],
      ...(card.reversible === true ? { reversible: true } : {}),
    };
  });
}
