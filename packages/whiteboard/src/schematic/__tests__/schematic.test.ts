import { describe, expect, it, vi } from "vitest";
import type { BoardElement } from "../../types";
import { buildSchematic, parseFill } from "../schematic";

const opts = { aspect: 16 / 10, dark: false };

const mind = (patch: Record<string, unknown>, children: unknown[] = []) => ({
  id: String(Math.random()),
  type: "mind-node",
  width: 80,
  height: 40,
  level: 1,
  direction: "right",
  children,
  ...patch,
});

describe("buildSchematic", () => {
  // 回归：旋转只作用于图元、范围仍取原框，长条旋转后会被示意图裁掉。
  it("视口完整包含旋转后的细长元素", () => {
    const schematic = buildSchematic(
      [{ id: "turned", type: "image", x: 0, y: 0, width: 2000, height: 20, rotation: 90 }],
      { aspect: 16 / 9, dark: false }
    );
    if (!schematic) throw new Error("非空示意图未生成");
    // 中心 (1000,10)，旋转后的外接框为 x=990~1010、y=-990~1010。
    const box = schematic.viewBox;
    expect(box.x).toBeLessThan(990);
    expect(box.x + box.w).toBeGreaterThan(1010);
    expect(box.y).toBeLessThan(-990);
    expect(box.y + box.h).toBeGreaterThan(1010);
  });

  it("空画布返回 null", () => {
    expect(buildSchematic([], opts)).toBeNull();
    expect(buildSchematic(undefined, opts)).toBeNull();
  });

  it("视口按卡片比例、内容居中", () => {
    const s = buildSchematic(
      [{ id: "a", type: "richtext", x: 0, y: 0, width: 2000, height: 200 }] as BoardElement[],
      opts
    )!;
    expect(s.viewBox.w / s.viewBox.h).toBeCloseTo(16 / 10);
    expect(s.viewBox.x + s.viewBox.w / 2).toBeCloseTo(1000);
    expect(s.viewBox.y + s.viewBox.h / 2).toBeCloseTo(100);
  });

  it("思维导图折叠一侧的子树不参与范围（旧坐标不会把示意图撑散）", () => {
    const far = mind({ x: 5000, y: 5000, level: 2 });
    const root = mind({ x: 0, y: 0, isRightFold: true }, [far]);
    const s = buildSchematic([root] as unknown as BoardElement[], opts)!;
    expect(s.viewBox.x + s.viewBox.w).toBeLessThan(2000);
    expect(s.viewBox.y + s.viewBox.h).toBeLessThan(2000);
  });

  it("展开的子节点画出连线与节点", () => {
    const child = mind({ x: 200, y: 0, level: 2 });
    const root = mind({ x: 0, y: 0 }, [child]);
    const s = buildSchematic([root] as unknown as BoardElement[], opts)!;
    expect(s.shapes.filter(shape => shape.kind === "path")).toHaveLength(1);
  });
});

describe("parseFill", () => {
  it("CSS 线性渐变解析成角度 + 色标，纯色原样返回", () => {
    expect(parseFill("#fff")).toBe("#fff");
    expect(parseFill("linear-gradient(310.93deg, #D6EBFF 6.86%, rgba(1, 2, 3, 0.5) 100%)")).toEqual(
      {
        angle: 310.93,
        stops: [
          { color: "#D6EBFF", offset: expect.closeTo(0.0686) },
          { color: "rgba(1, 2, 3, 0.5)", offset: 1 },
        ],
      }
    );
  });
});

it("受管缩略图按精确契约选择定义，不调用同类型的新版本", () => {
  const current = vi.fn(() => []),
    previous = vi.fn(() => [
      { kind: "rect" as const, x: 0, y: 0, w: 100, h: 50, r: 0, fill: "currentColor" },
    ]);
  const node = {
    id: "n",
    type: "example.shape",
    contractId: "old",
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    data: {},
  };
  const definition = { type: node.type, dataVersion: 2, render: () => null, schematic: current };
  expect(buildSchematic([node], { ...opts, definitions: [definition] })?.shapes).toHaveLength(1);
  expect(current).not.toHaveBeenCalled();
  buildSchematic([node], {
    ...opts,
    definitions: [definition],
    resolveDefinition: value =>
      value.contractId === "old"
        ? { ...definition, dataVersion: 1, schematic: previous }
        : undefined,
  });
  expect(previous).toHaveBeenCalledOnce();
  expect(current).not.toHaveBeenCalled();
});
it("不透明同名内置元素的示意图也保留占位", () => {
  const node = {
    id: "a",
    type: "arrow",
    contractId: "future",
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    data: {},
    points: null,
  };
  expect(buildSchematic([node], opts)?.shapes).toHaveLength(1);
});
