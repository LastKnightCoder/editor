import { describe, expect, it } from "vitest";
import { parsePartialQuizPrompts, parseQuizResponse } from "../quizParse";

const full = `\`\`\`json
[
  {"type":"qa","prompt":"什么是梯度下降？","detail":"沿负梯度方向更新参数"},
  {"type":"cloze","prompt":"学习率过大可能导致{{blank:发散}}","detail":""}
]
\`\`\``;

describe("parsePartialQuizPrompts", () => {
  it("只返回已经闭合的题目", () => {
    const partial = `[{"type":"qa","prompt":"第一题"},{"type":"qa","prompt":"第二`;
    expect(parsePartialQuizPrompts(partial)).toEqual(["第一题"]);
  });

  it("忽略字符串里的括号与转义引号", () => {
    const text = `[{"prompt":"含 {花括号} 和 \\"引号\\""}, {"prompt":"b"}]`;
    expect(parsePartialQuizPrompts(text)).toEqual(['含 {花括号} 和 "引号"', "b"]);
  });

  it("填空标记显示为下划线", () => {
    expect(parsePartialQuizPrompts(full)[1]).toBe("学习率过大可能导致____");
  });

  it("还没开始输出数组时为空", () => {
    expect(parsePartialQuizPrompts("好的，下面是题目：")).toEqual([]);
  });
});

describe("parseQuizResponse", () => {
  it("去掉代码块围栏并逐题转换", () => {
    const items = parseQuizResponse(full);
    expect(items).toHaveLength(2);
    expect(items[0].type).toBe("qa");
    expect(items[1].type).toBe("cloze");
    expect(items.every(item => item.selected)).toBe(true);
  });

  it("不是数组时报错", () => {
    expect(() => parseQuizResponse(`{"prompt":"x"}`)).toThrow();
  });

  it("解析 data.citations 并过滤白名单外 resourceId、回收 explanation 中的内联引用", () => {
    const raw = JSON.stringify([
      {
        type: "single-choice",
        prompt: "Raft 中谁负责接收客户端写请求？",
        data: {
          options: [
            { id: "1", label: "Leader", isCorrect: true },
            { id: "2", label: "Follower", isCorrect: false },
          ],
          explanation:
            "写请求统一由 Leader 处理 :vlref[Raft L42–50｜Leader 处理写请求]{resourceId=12 startLine=42 endLine=50} 。",
          citations: [
            ":vlref[Raft L42–50｜Leader 处理写请求]{resourceId=12 startLine=42 endLine=50}",
            ":vlref[越界资料]{resourceId=999 startLine=1}",
          ],
        },
      },
    ]);

    const items = parseQuizResponse(raw, {
      allowedResourceIds: [12],
      databaseName: "main.db",
      projectId: 5,
    });

    expect(items).toHaveLength(1);
    expect(items[0].data.explanation).toBe("写请求统一由 Leader 处理。");
    expect(items[0].data.citations).toEqual([
      {
        databaseName: "main.db",
        projectId: 5,
        resourceId: 12,
        startLine: 42,
        endLine: 50,
        label: "Raft L42–50",
        previewText: "Leader 处理写请求",
      },
    ]);
  });
});

it("字符串与结构化题目引用都拒绝显式跨来源身份及空白名单", () => {
  const raw = JSON.stringify([
    {
      type: "qa",
      prompt: "q",
      data: {
        citations: [
          ":vlref[A]{resourceId=1}",
          ":vlref[跨库]{resourceId=1 databaseName=other.db}",
          { resourceId: 1, projectId: 4 },
          { resourceId: 1, projectId: 0 },
        ],
      },
    },
  ]);
  const scope = { databaseName: "main.db", projectId: 3, allowedResourceIds: [1] };
  expect(parseQuizResponse(raw, scope)[0].data.citations).toEqual([
    expect.objectContaining({ resourceId: 1, projectId: 3, databaseName: "main.db" }),
  ]);
  expect(
    parseQuizResponse(raw, { ...scope, allowedResourceIds: [] })[0].data.citations
  ).toBeUndefined();
});
