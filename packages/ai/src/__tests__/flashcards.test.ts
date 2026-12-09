import { expect, it } from "vitest";
import { parseAnswerJudgementResponse } from "../flashcards";

it("评分反馈中的引号、换行、反斜线和括号往返后保持原文", () => {
  const feedback = {
    score: 8,
    comment: '解释了"全能性"。\n路径 C:\\culture\\new，示例 {a: [1]}',
    highlights: ["能区分 {脱分化} 和再分化"],
    missingPoints: [],
    suggestions: ['补充 "激素比例" 的影响'],
  };
  for (const wrap of [
    (json: string) => json,
    (json: string) => `\n\`\`\`json\n${json}\n\`\`\`\n`,
    (json: string) => `评分如下：\n${json}\n说明：符号 } 不属于评分结果。`,
  ]) {
    expect(parseAnswerJudgementResponse(wrap(JSON.stringify(feedback)))).toEqual(feedback);
  }
});

// 线上评分曾因引号损坏或字符串截断直接暴露 SyntaxError，不能从残缺结果中采用分数。
it.each([
  ["引号未转义", '{"score":8,"comment":"缺少"全能性"说明"}'],
  ["字符串截断", '{"score":8,"suggestions":["补充 {脱分化} 的过程'],
  ["对象未闭合", '{"score":8,"suggestions":[]'],
  ["反馈类型错误", '{"score":8,"suggestions":[{}]}'],
  ["分数无效", '{"score":11}'],
  ["缺少分数", '{"comment":"正确"}'],
  ["根节点为数组", '[{"score":8}]'],
  ["出现多个评分对象", '{"score":8}\n{"score":2}'],
  ["说明中又给出另一评分", '{"score":8}\n更正：{"score":2}'],
])("%s 时返回可识别的格式错误而非评分", (_name, response) => {
  let failure: unknown;
  try {
    parseAnswerJudgementResponse(response);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(SyntaxError);
  expect(failure).toMatchObject({ code: "ANSWER_JUDGEMENT_INVALID_RESPONSE" });
  expect((failure as Error).message).not.toContain(response);
});
