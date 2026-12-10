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
