/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// 笔触弹层依赖 BoardProvider（useBoard），与本组件行为断言无关
vi.mock("../../SketchPopover", () => ({
  default: () => null,
}));

import ArrowSetter from "../index";
import { EArrowLineType, EMarkerType, type ArrowElement } from "../../../../types";

/* ───────── 组件行为 ───────── */

const roots: Root[] = [];

function makeElement(overrides: Partial<ArrowElement> = {}): ArrowElement {
  return {
    id: "arrow-1",
    type: "arrow",
    lineType: EArrowLineType.STRAIGHT,
    source: { marker: EMarkerType.Arrow },
    target: { marker: EMarkerType.Arrow },
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
    ],
    lineWidth: 2,
    ...overrides,
  };
}

/** 受控宿主：onChange 记录新 element 并回写，贴近属性条真实用法 */
function mountSetter(initial: ArrowElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  let current = initial;
  const received: ArrowElement[] = [];
  function Harness() {
    return (
      <ArrowSetter
        element={current}
        onChange={next => {
          received.push(next);
          current = next;
        }}
      />
    );
  }
  void act(() => {
    root.render(<Harness />);
  });
  return { received };
}

function openPopover(label: string) {
  void act(() => {
    (document.querySelector(`button[aria-label="${label}"]`) as HTMLElement).click();
  });
}

function clickOption(label: string) {
  void act(() => {
    (document.querySelector(`button[aria-label="${label}"]`) as HTMLElement).click();
  });
}

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

describe("ArrowSetter 组件", () => {
  it("切出正交线型会清空手动路径，样式预设不保存几何坐标", () => {
    const writes = vi.spyOn(Storage.prototype, "setItem");
    try {
      const { received } = mountSetter(
        makeElement({
          lineType: EArrowLineType.ORTHOGONAL,
          waypoints: [
            { x: 50, y: 0 },
            { x: 50, y: 100 },
          ],
        })
      );
      openPopover("线型");
      clickOption("直线");
      expect(received.at(-1)?.lineType).toBe(EArrowLineType.STRAIGHT);
      expect(received.at(-1)?.waypoints).toBeUndefined();
      const saved = writes.mock.calls.at(-1);
      if (!saved) throw new Error("样式预设没有写入");
      const preset = JSON.parse(saved[1]);
      expect(Object.hasOwn(preset, "points") || Object.hasOwn(preset, "waypoints")).toBe(false);
    } finally {
      writes.mockRestore();
    }
  });
  it("端点弹层的起点和终点预览各自引用可见的箭头图形", () => {
    mountSetter(makeElement());
    openPopover("端点");
    const options = document.querySelectorAll('button[aria-label="标准箭头"]');
    for (const [index, endpoint] of ["marker-start", "marker-end"].entries()) {
      const preview = options[index].querySelector("svg");
      const ref = preview?.querySelector(`path[${endpoint}]`)?.getAttribute(endpoint);
      const id = ref?.match(/^url\(#(.+)\)$/)?.[1];
      const marker = document.getElementById(id ?? "");
      expect(marker?.tagName).toBe("marker");
      expect(marker?.closest("svg")).toBe(preview);
    }
  });

  it("样式弹层选虚线档 → dashed=true 且写入对应 dashArray", () => {
    const { received } = mountSetter(makeElement());
    openPopover("样式");
    clickOption("点线");
    expect(received).toHaveLength(1);
    expect(received[0].dashed).toBe(true);
    expect(received[0].dashArray).toEqual([2, 2]);
  });

  it("样式弹层选实线 → dashed=false", () => {
    const { received } = mountSetter(makeElement({ dashed: true, dashArray: [2, 2] }));
    openPopover("样式");
    clickOption("实线");
    expect(received).toHaveLength(1);
    expect(received[0].dashed).toBe(false);
  });

  it("默认速度 3 高亮「中」，选「快」写入 animationSpeed=6", () => {
    const { received } = mountSetter(makeElement({ animated: true, animationSpeed: 3 }));
    openPopover("流动动画");
    expect(document.querySelector('button[aria-label="中"][aria-pressed="true"]')).not.toBeNull();
    clickOption("快");
    expect(received).toHaveLength(1);
    expect(received[0].animationSpeed).toBe(6);
  });
});
