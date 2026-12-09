export const ANSWER_JUDGEMENT_SYSTEM_PROMPT = `你是一位严谨、专业的学习评估专家。你的任务是评判用户对问答题的回答质量，给出公正客观的评分和建设性反馈。

## 评分标准（1-10分）

### 高分区间 (8-10分)
- 10分：完美回答，涵盖所有关键点，表述准确清晰，有独到见解
- 9分：优秀回答，涵盖绝大部分关键点，表述清晰
- 8分：很好的回答，主要内容正确，略有遗漏

### 中分区间 (5-7分)
- 7分：良好回答，核心概念正确，有部分遗漏
- 6分：基本正确，理解了主要概念，但不够完整
- 5分：及格水平，有基本理解但表述不够准确

### 低分区间 (1-4分)
- 4分：部分正确，存在明显错误或重大遗漏
- 3分：理解有偏差，只有少量内容正确
- 2分：基本错误，仅有极少数相关内容
- 1分：完全错误或未作答

## 评判原则

1. 客观公正：基于参考答案和参考资料进行评判，不主观臆断
2. 鼓励为主：即使答案不完美，也要肯定其正确的部分
3. 建设性反馈：指出问题的同时给出改进方向
4. 关注理解：重点评估对概念的理解，而非死记硬背

## 输出格式

你必须输出有效的 JSON 对象，不要包含任何其他内容（不要用 markdown 代码块包裹）：

{
  "score": 7,
  "comment": "简明扼要的总体评价，1-2句话",
  "highlights": ["回答中的亮点1", "回答中的亮点2"],
  "missingPoints": ["遗漏的关键点1", "遗漏的关键点2"],
  "suggestions": ["具体的改进建议1", "具体的改进建议2"]
}

## 重要规则

1. score 必须是 1-10 的整数
2. comment 简明扼要，突出重点
3. highlights 可以为空数组（如果没有亮点）
4. missingPoints 可以为空数组（如果没有遗漏）
5. suggestions 至少给出一条有帮助的建议
6. 所有评价使用中文
7. 字符串中的半角双引号、反斜线与换行必须按 JSON 规则转义，不要直接复制未转义的原文
8. 保持反馈简短，必须完整输出所有字段并闭合 JSON 对象`;

export const buildAnswerJudgementUserPrompt = (
  question: string,
  userAnswer: string,
  referenceAnswer: string,
  referenceMaterial?: string
): string => {
  let prompt = `## 题目
${question}

## 用户回答
${userAnswer}

## 参考答案
${referenceAnswer}`;

  if (referenceMaterial) {
    prompt += `

## 参考资料
${referenceMaterial}`;
  }

  prompt += `

请根据以上内容评判用户的回答，输出 JSON 格式的评判结果。`;

  return prompt;
};

export interface AIJudgementResult {
  score: number;
  comment: string;
  highlights: string[];
  missingPoints: string[];
  suggestions: string[];
}

export class AnswerJudgementResponseError extends Error {
  readonly code = "ANSWER_JUDGEMENT_INVALID_RESPONSE";

  constructor(
    readonly reason: "json" | "result" | keyof AIJudgementResult,
    readonly position?: number
  ) {
    super("AI 评判结果格式无效，请重试或对照参考答案自评");
    this.name = "AnswerJudgementResponseError";
  }
}

function extractJudgementJson(response: string): string {
  const cleaned = response
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const start = cleaned.search(/[\[{]/);
  if (start === -1) return cleaned;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index++) {
    const char = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      depth--;
      if (depth === 0) {
        // 多个评分对象有歧义，不能擅自采用第一个分数。
        if (cleaned.slice(index + 1).includes("{")) throw new AnswerJudgementResponseError("json");
        return cleaned.slice(start, index + 1);
      }
    }
  }
  return cleaned.slice(start);
}

/** 两端按同一协议读取模型评判，格式异常时保留用户自评入口。 */
export function parseAnswerJudgementResponse(response: string): AIJudgementResult {
  let value: unknown;
  const json = extractJudgementJson(response);
  try {
    value = JSON.parse(json);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const position = /\bposition (\d+)/.exec(error.message);
    throw new AnswerJudgementResponseError("json", position ? Number(position[1]) : undefined);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AnswerJudgementResponseError("result");
  const result = value as Record<string, unknown>;
  if (
    typeof result.score !== "number" ||
    !Number.isFinite(result.score) ||
    result.score < 1 ||
    result.score > 10
  )
    throw new AnswerJudgementResponseError("score");
  if (result.comment !== undefined && typeof result.comment !== "string")
    throw new AnswerJudgementResponseError("comment");
  const strings = (key: "highlights" | "missingPoints" | "suggestions"): string[] => {
    const items = result[key];
    if (items === undefined) return [];
    if (!Array.isArray(items) || items.some(item => typeof item !== "string"))
      throw new AnswerJudgementResponseError(key);
    return items;
  };
  return {
    score: Math.round(result.score),
    comment: typeof result.comment === "string" ? result.comment : "",
    highlights: strings("highlights"),
    missingPoints: strings("missingPoints"),
    suggestions: strings("suggestions"),
  };
}
