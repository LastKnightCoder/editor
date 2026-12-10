import {
  resolveActiveClozeGroup,
  extractActiveBlanksFromNodes,
  extractClozeGroupsFromNodes,
  parseClozeTextSegments,
} from "./flashcard-cloze";
import { describe, expect, it } from "vitest";
import { judgeClozeBlank } from "./flashcard-cloze";

describe("填空宽松判分", () => {
  it("忽略大小写、首尾空格、全半角与中英文标点差异", () => {
    const blank = { answer: "O(n log n)", alternativeAnswers: ["n log n"] };
    expect(judgeClozeBlank(blank, "  o(n   log n) ")).toBe("exact");
    expect(judgeClozeBlank(blank, "Ｏ（ｎ　ｌｏｇ　ｎ）")).toBe("exact");
    expect(judgeClozeBlank(blank, "N log N")).toBe("exact");
  });

  it("开启宽松判分时，长度 ≥4 的答案允许 1 字符拼写偏差并返回 fuzzy", () => {
    const blank = { answer: "spaced repetition" };
    expect(judgeClozeBlank(blank, "spaced repetiton", { fuzzy: true })).toBe("fuzzy");
    expect(judgeClozeBlank(blank, "spaced repetiton", { fuzzy: false })).toBe("wrong");
    // 偏差 ≥2 不容错
    expect(judgeClozeBlank(blank, "spaced rptition", { fuzzy: true })).toBe("wrong");
  });

  it("短答案（长度 <4）不做模糊容错，避免误判", () => {
    const blank = { answer: "TCP" };
    expect(judgeClozeBlank(blank, "UDP", { fuzzy: true })).toBe("wrong");
    expect(judgeClozeBlank(blank, "TDP", { fuzzy: true })).toBe("wrong");
    expect(judgeClozeBlank(blank, "tcp", { fuzzy: true })).toBe("exact");
  });

  it("数字、年份与公式指数不同时不做模糊容错", () => {
    expect(judgeClozeBlank({ answer: "2024" }, "20.24")).toBe("wrong");
    expect(judgeClozeBlank({ answer: "1.234" }, "1234")).toBe("wrong");
    expect(judgeClozeBlank({ answer: "1.23" }, "1,23", { fuzzy: false })).toBe("wrong");
    expect(judgeClozeBlank({ answer: "1e3" }, "1e-3")).toBe("wrong");
    expect(judgeClozeBlank({ answer: "2024" }, "２０２４。")).toBe("exact");
    expect(judgeClozeBlank({ answer: "O(n²)" }, "O(n)", { fuzzy: true })).toBe("wrong");
    expect(judgeClozeBlank({ answer: "1949" }, "1948", { fuzzy: true })).toBe("wrong");
    expect(judgeClozeBlank({ answer: "HTTP/2" }, "HTTP/1", { fuzzy: true })).toBe("wrong");
    expect(judgeClozeBlank({ answer: "HTTP/2" }, "HTP/2", { fuzzy: true })).toBe("fuzzy");
  });
});

it("parses grouped {{c1::...}} and legacy {{blank:...}} markers cleanly", () => {
  const segs = parseClozeTextSegments(
    "CPU 先查 {{c1::TLB::快表}}，再查 {{c2::多级页表}}，最后 {{blank:物理页帧}}"
  );
  const blanks = segs.filter(s => s.kind === "blank");
  expect(blanks).toEqual([
    { kind: "blank", text: "TLB", answer: "TLB", placeholder: "快表", group: 1 },
    { kind: "blank", text: "多级页表", answer: "多级页表", placeholder: "", group: 2 },
    { kind: "blank", text: "物理页帧", answer: "物理页帧", placeholder: "", group: 1 },
  ]);
});

it("filters active blanks by clozeGroup and falls back safely when group missing", () => {
  const nodes = [
    {
      type: "paragraph",
      children: [
        { type: "flashcard-blank", blankId: "b1", answer: "TLB", group: 1 },
        { type: "flashcard-blank", blankId: "b2", answer: "PFN", group: 1 },
        { type: "flashcard-blank", blankId: "b3", answer: "缺页中断", group: 2 },
      ],
    },
  ];
  expect(extractClozeGroupsFromNodes(nodes)).toEqual([1, 2]);
  expect(extractActiveBlanksFromNodes(nodes, 1).map(b => b.blankId)).toEqual(["b1", "b2"]);
  expect(extractActiveBlanksFromNodes(nodes, 2).map(b => b.blankId)).toEqual(["b3"]);
  expect(extractActiveBlanksFromNodes(nodes, 5).map(b => b.blankId)).toEqual(["b1", "b2", "b3"]);
});

it("考察组消失后，渲染与判分统一回退到全部填空", () => {
  const nodes = [
    {
      type: "paragraph",
      children: [{ type: "flashcard-blank", blankId: "b", answer: "答案", group: 2 }],
    },
  ];
  const active = resolveActiveClozeGroup(nodes, 1);
  expect(active).toBeUndefined();
  expect(extractActiveBlanksFromNodes(nodes, active).map(b => b.blankId)).toEqual(["b"]);
});
