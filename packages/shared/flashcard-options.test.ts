import { describe, expect, it } from "vitest";
import {
  computeShuffledOptionIds,
  FLASHCARD_SHUFFLE_OPTIONS_STORAGE_KEY,
  hasOptionLetterReference,
  isPinnedBottomOption,
  readShuffleOptionsPreference,
  resolveDisplayOptions,
  writeShuffleOptionsPreference,
} from "./flashcard-options";

const opt = (id: string, label: string) => ({ id, label });

// 固定返回 0：Fisher-Yates 会把原数组循环右移一位，便于确定性验证洗牌真的发生
const deterministicRandom = () => 0;

describe("flashcard-options 洗牌边界规则", () => {
  it("汇总类选项（中英文）固定留在末尾，前面普通选项照常打乱", () => {
    const options = [
      opt("1", "二进制分帧"),
      opt("2", "多路复用"),
      opt("3", "HPACK 头部压缩"),
      opt("4", "以上皆是"),
    ];
    expect(computeShuffledOptionIds(options, deterministicRandom)).toEqual(["2", "3", "1", "4"]);

    const dualPinned = [
      opt("1", "First"),
      opt("2", "Second"),
      opt("3", "All of the above"),
      opt("4", "None of the above"),
    ];
    expect(computeShuffledOptionIds(dualPinned, deterministicRandom)).toEqual(["2", "1", "3", "4"]);
  });

  it("普通选项以「所有/全部/All/Both」开头时不会被误判为汇总置底项", () => {
    expect(isPinnedBottomOption("所有线程共享同一个堆内存")).toBe(false);
    expect(isPinnedBottomOption("全部采用二进制分帧传输")).toBe(false);
    expect(isPinnedBottomOption("All packets carry a sequence number")).toBe(false);
    expect(isPinnedBottomOption("Both client and server exchange SYN")).toBe(false);
    expect(isPinnedBottomOption("D. 以上都不对。")).toBe(true);
    expect(isPinnedBottomOption("上述说法均正确")).toBe(true);
    expect(isPinnedBottomOption("None of the above.")).toBe(true);
  });

  it("含选项字母交叉引用时整题保持原序，不被常见技术词误伤", () => {
    const cnCrossRef = [
      opt("1", "支持多路复用"),
      opt("2", "支持头部压缩"),
      opt("3", "A 和 B 均正确"),
      opt("4", "两者都错"),
    ];
    expect(hasOptionLetterReference(cnCrossRef)).toBe(true);
    expect(computeShuffledOptionIds(cnCrossRef, deterministicRandom)).toEqual(["1", "2", "3", "4"]);

    const enCrossRef = [
      opt("1", "TCP"),
      opt("2", "UDP"),
      opt("3", "Both A and B"),
      opt("4", "Neither"),
    ];
    expect(computeShuffledOptionIds(enCrossRef, deterministicRandom)).toEqual(["1", "2", "3", "4"]);

    // 常见技术词（A/B 测试、B/S 架构、C++、带 A. 前缀）不应触发跳过
    const techTerms = [
      opt("1", "A. 使用 A/B 测试验证转化率"),
      opt("2", "B. 采用 B/S 架构部署"),
      opt("3", "C. 用 C 和 C++ 编写底层模块"),
    ];
    expect(hasOptionLetterReference(techTerms)).toBe(false);
    expect(computeShuffledOptionIds(techTerms, deterministicRandom)).toEqual(["2", "3", "1"]);
  });

  it("复习中途编辑卡片增删改选项时，保留已有顺序且汇总项仍在末尾", () => {
    const edited = [
      opt("1", "改写后的选项1"),
      opt("2", "选项2"),
      opt("5", "新增干扰项"),
      opt("4", "以上皆是"),
    ];
    expect(resolveDisplayOptions(edited, ["2", "3", "1", "4"]).map(o => o.id)).toEqual([
      "2",
      "1",
      "5",
      "4",
    ]);
    expect(resolveDisplayOptions(edited, null).map(o => o.id)).toEqual(["1", "2", "5", "4"]);
  });

  it("本地偏好默认开启，读写与异常存储均可安全回退", () => {
    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    expect(readShuffleOptionsPreference(memoryStorage)).toBe(true);
    writeShuffleOptionsPreference(false, memoryStorage);
    expect(store.get(FLASHCARD_SHUFFLE_OPTIONS_STORAGE_KEY)).toBe("0");
    expect(readShuffleOptionsPreference(memoryStorage)).toBe(false);
    writeShuffleOptionsPreference(true, memoryStorage);
    expect(readShuffleOptionsPreference(memoryStorage)).toBe(true);

    const brokenStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readShuffleOptionsPreference(brokenStorage)).toBe(true);
    expect(() => writeShuffleOptionsPreference(false, brokenStorage)).not.toThrow();
  });
});
