import { describe, expect, it } from "vitest";
import { computeMediaToolbarPosition, type RectLike } from "../position";

const rect = (left: number, top: number, width: number, height: number): RectLike => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

const viewport = rect(200, 40, 1000, 700); // top=40, bottom=740, left=200, right=1200
const toolbar = { width: 320, height: 38 };

describe("computeMediaToolbarPosition", () => {
  it("块上方空间足够时，工具条居中浮在块上方", () => {
    const pos = computeMediaToolbarPosition({
      anchor: rect(450, 200, 500, 300),
      viewport,
      toolbar,
    });
    expect(pos).toEqual({
      top: 200 - 12 - 38,
      left: 450 + 250 - 160,
      visible: true,
    });
  });

  it("短块贴近视口顶部、上方放不下时，工具条翻到块下方", () => {
    const pos = computeMediaToolbarPosition({
      anchor: rect(450, 60, 500, 220),
      viewport,
      toolbar,
    });
    expect(pos).toEqual({
      top: 280 + 12,
      left: 540,
      visible: true,
    });
  });

  // 回归：长图位于视口顶部时，上方放不下且底部在视口外，旧逻辑翻到下方导致工具条落出屏幕
  it("长图靠近视口顶部且上下都放不下时，工具条贴在块可视顶部内侧", () => {
    const pos = computeMediaToolbarPosition({
      anchor: rect(450, 70, 500, 1000),
      viewport,
      toolbar,
    });
    expect(pos).toEqual({
      top: 70 + 8,
      left: 540,
      visible: true,
    });
  });

  it("长图已滚过视口顶边且底部仍在视口外时，工具条固定在视口顶安全边距处", () => {
    const pos = computeMediaToolbarPosition({
      anchor: rect(450, -300, 500, 1200),
      viewport,
      toolbar,
    });
    expect(pos).toEqual({
      top: 40 + 8,
      left: 540,
      visible: true,
    });
  });

  it("块完全滚出视口时隐藏工具条", () => {
    expect(
      computeMediaToolbarPosition({
        anchor: rect(450, -400, 500, 300),
        viewport,
        toolbar,
      }).visible
    ).toBe(false);
    expect(
      computeMediaToolbarPosition({
        anchor: rect(450, 800, 500, 300),
        viewport,
        toolbar,
      }).visible
    ).toBe(false);
  });

  it("靠边窄块居中超出可视区时，水平约束在可视区左右边界内", () => {
    const leftEdge = computeMediaToolbarPosition({
      anchor: rect(210, 200, 80, 120),
      viewport,
      toolbar,
    });
    expect(leftEdge.left).toBe(200 + 8);

    const rightEdge = computeMediaToolbarPosition({
      anchor: rect(1110, 200, 80, 120),
      viewport,
      toolbar,
    });
    expect(rightEdge.left).toBe(1200 - 320 - 8);
  });
});
