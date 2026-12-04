import { describe, expect, it } from "vitest";
import type { PageDestination } from "@embedpdf/engine";
import {
  EMPTY_JUMP_HISTORY,
  canGoBack,
  canGoForward,
  classifyLinkUri,
  computePreviewCropRect,
  destinationPoint,
  nextJump,
  previousJump,
  pushJump,
  stepBack,
  stepForward,
  type JumpLocation,
} from "../jumpHistory";

const loc = (pageNumber: number, y = 0, section?: string): JumpLocation => ({
  pageIndex: pageNumber - 1,
  pageNumber,
  y,
  section,
});

const pageRef = { kind: "objectNumber" as const, objectNumber: 12 };
const previewSize = { width: 392, height: 240 };

describe("jumpHistory", () => {
  it("记录跳转、支持后退/前进，并在后退后发起新跳转时截断旧前进分支", () => {
    let history = EMPTY_JUMP_HISTORY;
    expect(canGoBack(history)).toBe(false);
    expect(canGoForward(history)).toBe(false);

    // 第 3 页跳到第 11 页
    history = pushJump(history, loc(3, 180, "3.2 Attention"), loc(11, 420, "References"));
    expect(canGoBack(history)).toBe(true);
    expect(canGoForward(history)).toBe(false);
    expect(previousJump(history)).toEqual(loc(3, 180, "3.2 Attention"));

    // 再从第 11 页跳到第 5 页
    history = pushJump(history, loc(11, 450, "References"), loc(5, 80, "Experiments"));
    expect(previousJump(history)?.pageNumber).toBe(11);

    // 后退到第 11 页（同时记住第 5 页最新滚动位置 y=120）
    const back1 = stepBack(history, loc(5, 120, "Experiments"));
    history = back1.state;
    expect(back1.target).toEqual(loc(11, 450, "References"));
    expect(nextJump(history)).toEqual(loc(5, 120, "Experiments"));

    // 从第 11 页再跳到第 8 页，截断掉原来的第 5 页前进分支
    history = pushJump(history, loc(11, 460, "References"), loc(8, 200, "Appendix"));
    expect(canGoForward(history)).toBe(false);
    expect(history.entries.map(e => e.pageNumber)).toEqual([3, 11, 8]);

    // 连续后退回到起点后再前进
    const back2 = stepBack(history);
    const back3 = stepBack(back2.state);
    expect(back3.target?.pageNumber).toBe(3);
    expect(canGoBack(back3.state)).toBe(false);
    expect(canGoForward(back3.state)).toBe(true);

    const fwd = stepForward(back3.state);
    expect(fwd.target?.pageNumber).toBe(11);
  });

  it("忽略同页微距跳转并按上限淘汰最早记录", () => {
    const unchanged = pushJump(EMPTY_JUMP_HISTORY, loc(2, 100), loc(2, 120));
    expect(unchanged).toEqual(EMPTY_JUMP_HISTORY);

    let history = EMPTY_JUMP_HISTORY;
    for (let page = 1; page <= 6; page++) {
      history = pushJump(history, loc(page, 0), loc(page + 1, 0), 4);
    }
    expect(history.entries).toHaveLength(4);
    expect(history.entries.map(e => e.pageNumber)).toEqual([4, 5, 6, 7]);
    expect(history.cursor).toBe(3);
  });
});

describe("computePreviewCropRect & destinationPoint", () => {
  it("从各类型 PageDestination 提取目标坐标，裁剪框留出上方余白并夹在页高内", () => {
    const pageSize = { width: 612, height: 792 };
    const destMid: PageDestination = { kind: "xyz", page: pageRef, x: 72, y: 400, zoom: null };
    expect(destinationPoint(destMid)).toEqual({ x: 72, y: 400 });

    const midCrop = computePreviewCropRect(destMid, pageSize, previewSize);
    expect(midCrop.rect.x).toBe(0);
    expect(midCrop.rect.width).toBe(612);
    expect(midCrop.rect.y).toBe(372);
    expect(midCrop.rect.y + midCrop.rect.height).toBeLessThanOrEqual(792);
    expect(midCrop.indicatorFraction).toBeGreaterThan(0);
    expect(midCrop.indicatorFraction).toBeLessThan(0.3);

    // 靠近页底时自动向上夹紧，不越界
    const destBottom: PageDestination = { kind: "fitH", page: pageRef, y: 760 };
    const bottomCrop = computePreviewCropRect(destBottom, pageSize, previewSize);
    expect(bottomCrop.rect.y + bottomCrop.rect.height).toBe(792);
    expect(bottomCrop.indicatorFraction).toBeGreaterThan(0.7);
  });

  // 窄页曾被 object-cover 二次裁剪，目标行在位图内却不在卡片的可见范围内。
  it.each([
    { width: 200, height: 400, y: 390 },
    { width: 2, height: 1000, y: 999 },
    { width: 612, height: 8, y: 8 },
    { width: 612, height: 792, y: 0 },
    { width: 612, height: 792, y: 900 },
  ])("极端页面尺寸下目标仍位于完整可显示的裁剪范围 $width × $height", ({ width, height, y }) => {
    const { rect, indicatorFraction } = computePreviewCropRect(
      { kind: "fitH", page: pageRef, y },
      { width, height },
      previewSize
    );
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.y + rect.height).toBeLessThanOrEqual(height);
    expect((rect.height / rect.width) * previewSize.width).toBeLessThanOrEqual(previewSize.height);
    expect(rect.y + indicatorFraction * rect.height).toBeCloseTo(Math.min(y, height));
  });

  it("没有纵向坐标的 fit 跳转预读页首", () => {
    const crop = computePreviewCropRect(
      { kind: "fit", page: pageRef },
      { width: 612, height: 792 },
      previewSize
    );
    expect(crop.rect.y).toBe(0);
    expect(crop.indicatorFraction).toBe(0);
  });
});

describe("classifyLinkUri", () => {
  it("区分网页外链、mailto 与危险协议", () => {
    expect(classifyLinkUri("https://arxiv.org/abs/1706.03762")).toEqual({
      kind: "web",
      uri: "https://arxiv.org/abs/1706.03762",
      host: "arxiv.org",
      displayPath: "/abs/1706.03762",
    });
    expect(classifyLinkUri("mailto:author@example.com?subject=hi")).toEqual({
      kind: "external",
      uri: "mailto:author@example.com?subject=hi",
      host: "author@example.com",
      displayPath: "",
    });
    expect(classifyLinkUri("javascript:alert(1)").kind).toBe("blocked");
    expect(classifyLinkUri("file:///etc/passwd").kind).toBe("blocked");
    expect(classifyLinkUri("not a url").kind).toBe("blocked");
  });
});
