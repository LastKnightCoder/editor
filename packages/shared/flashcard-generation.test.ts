import { expect, it } from "vitest";
import {
  computeCardLexicalSimilarity,
  fuseDedupScore,
  matchCandidateAgainstExisting,
  mergeFlashcardDataPreservingSrs,
} from "./flashcard-generation";
const richText = (text: string) => [{ type: "paragraph", children: [{ type: "formatted", text }] }];
const plainText = (nodes: ReturnType<typeof richText>) =>
  nodes.map(n => n.children.map(c => c.text).join("")).join("\n");
it("detects near-duplicate Chinese cards lexically and elevates paraphrased cards via semantic score", () => {
  const existing = [
    {
      id: 104,
      deckId: 1,
      promptText: "简述 TLB 缺失时的处理步骤。",
      answerText: "CPU 访问内存中的页表获取物理地址并回填 TLB。",
      stability: 19.4,
      reviewCount: 7,
    },
  ];

  const near = matchCandidateAgainstExisting(
    {
      promptText: "简述 TLB 缺失时的处理流程与步骤？",
      answerText: "查多级页表获取物理地址并回填 TLB，若无效则触发缺页中断。",
    },
    existing
  );
  expect(near.matchedCard?.id).toBe(104);
  expect(near.verdict === "similar" || near.verdict === "duplicate").toBe(true);
  expect(near.defaultResolution).toBe("skip");

  // 换一种说法的英文/中文释义：纯词面很低，但叠加向量相似度 0.84 后仍可召回为 similar
  const lexLow = computeCardLexicalSimilarity(
    "Why does address translation stay fast?",
    "Hardware caches hot page entries.",
    "虚拟地址转换为什么通常不慢？",
    "MMU 缓存热点映射。"
  );
  expect(lexLow).toBeLessThan(0.3);
  const fused = fuseDedupScore(lexLow, 0.84);
  expect(fused.verdict).toBe("similar");
  expect(fused.defaultResolution).toBe("skip");
});

it("preserves existing srs and sibling metadata when merging content", () => {
  const existingSrs = { learning: null, lapses: 3, buriedUntil: 999999 };
  const merged = mergeFlashcardDataPreservingSrs(
    {
      answer: "查页表并回填 TLB",
      srs: existingSrs,
      siblingGroupId: "grp-1",
    },
    {
      answer: "若页表项有效位为 0 则触发缺页中断",
      explanation: "有效位决定是否在物理内存中",
      srs: { learning: null, lapses: 0 },
    },
    ["OS"],
    ["OS", "TLB"]
  );
  expect(merged.data.srs).toEqual(existingSrs);
  expect(merged.data.siblingGroupId).toBe("grp-1");
  expect(merged.data.answer).toContain("查页表并回填 TLB");
  expect(merged.data.answer).toContain("缺页中断");
  expect(merged.data.explanation).toBe("有效位决定是否在物理内存中");
  expect(merged.tags).toEqual(["OS", "TLB"]);
});

it("合并补充保留原富文本结构，并让可见答案和解析包含新增内容", () => {
  const oldAnswer = richText("原答案");
  const result = mergeFlashcardDataPreservingSrs(
    {
      answer: "原答案",
      answerRich: oldAnswer,
      explanation: "原解析",
      explanationRich: richText("原解析"),
    },
    { answer: "补充答案", explanation: "补充解析" },
    [],
    []
  );
  expect(plainText(result.data.answerRich)).toContain("补充答案");
  expect(plainText(result.data.explanationRich)).toContain("补充解析");
  expect(result.data.answerRich[0]).toEqual(oldAnswer[0]);
  expect(oldAnswer).toEqual(richText("原答案"));
});
