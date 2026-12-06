// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchToken } from "@embedpdf/react/search";
import { StageToken } from "@embedpdf/react/stage";
import { createJumpNavigation } from "../jumpNavigation";
import { EMPTY_JUMP_HISTORY, previousJump, type JumpHistoryState } from "../jumpHistory";
import { readStagePosition } from "../readingPosition";
import { openLinkPdf } from "./pdfLinkFixture";

let fixture: Awaited<ReturnType<typeof openLinkPdf>>;

beforeEach(async () => {
  vi.stubGlobal("Worker", undefined);
  fixture = await openLinkPdf();
});
afterEach(async () => {
  vi.useRealTimers();
  await fixture.close();
  vi.unstubAllGlobals();
});

function setup() {
  // 测试充当 Stage DOM 宿主，显式提供宿主负责上报的视口尺寸。
  const stage = fixture.kernel.capability(
    StageToken
  ) as import("@embedpdf/react/stage").StageCapability & {
    setViewportSize: (size: { width: number; height: number }) => void;
  };
  stage.setViewportSize({ width: 400, height: 400 });
  const pageIndices = new Map(fixture.pages.map(page => [page.ref.objectNumber, page.index]));
  let history: JumpHistoryState = EMPTY_JUMP_HISTORY;
  const navigation = createJumpNavigation({
    stage,
    search: fixture.kernel.capability(SearchToken),
    pageIndices: () => pageIndices,
    sectionTitle: () => undefined,
    onHistoryChange: next => {
      history = next;
    },
    onCitationHit: () => undefined,
    onDestination: () => undefined,
  });
  return {
    stage,
    navigation,
    position: () => readStagePosition(stage, pageIndices),
    history: () => history,
  };
}

describe("跳转导航", () => {
  // 原实现先记录 y=0，同页页首引用在真正搜索落点出现之前就被微距去重丢弃。
  it("同页引用按搜索得到的落点入栈，并保留搜索前的起点", async () => {
    const ctx = setup();
    const origin = ctx.position();
    await ctx.navigation.toCitation({ pageNumber: 1, previewText: "target citation appears here" });
    expect(previousJump(ctx.history())).toMatchObject({
      pageNumber: origin?.page,
      x: origin?.x,
      y: origin?.y,
    });
    expect(ctx.history().entries.at(-1)?.y).toBeGreaterThan(600);
  });

  it("新引用到达后忽略较早的异步搜索结果", async () => {
    const ctx = setup();
    const earlier = ctx.navigation.toCitation({
      pageNumber: 1,
      previewText: "target citation appears here",
    });
    const latest = ctx.navigation.toCitation({ pageNumber: 2, previewText: "alpha beta" });
    await Promise.all([earlier, latest]);
    expect(ctx.history().entries.map(entry => entry.pageNumber)).toEqual([1, 2]);
    expect(ctx.history().entries.at(-1)?.y).toBeLessThan(300);
  });

  it("无匹配文本时只记录一次页首回退，取消后不再写历史", async () => {
    const ctx = setup();
    await ctx.navigation.toCitation({
      pageNumber: 2,
      previewText: "text absent from this document",
    });
    expect(ctx.history().entries.map(entry => entry.pageNumber)).toEqual([1, 2]);
    expect(ctx.history().entries.at(-1)?.y).toBe(0);
    const previous = ctx.history();
    const pending = ctx.navigation.toCitation({ pageNumber: 1, previewText: "alpha beta" });
    ctx.navigation.cancel();
    await pending;
    expect(ctx.history()).toBe(previous);
  });

  // 旋转后的纵向滚动由 PDF x 表达，丢弃它会把返回位置变成页面另一端。
  it.each([0, 90, 180, 270] as const)("旋转 %s° 后往返仍还原完整坐标", rotation => {
    const ctx = setup();
    ctx.stage.setViewRotation(rotation);
    ctx.stage.reveal(0, {
      rect: { x: 150, y: 700, width: 0, height: 0 },
      align: { x: "start", y: "start" },
      behavior: "instant",
    });
    const origin = ctx.position();
    ctx.navigation.record(1);
    ctx.stage.goToPage(1, { behavior: "instant" });
    const destination = ctx.position();
    vi.useFakeTimers();
    ctx.navigation.back();
    vi.advanceTimersByTime(1000);
    expect(ctx.position()?.x).toBeCloseTo(origin?.x ?? 0, 1);
    expect(ctx.position()?.y).toBeCloseTo(origin?.y ?? 0, 1);
    ctx.navigation.forward();
    vi.advanceTimersByTime(1000);
    expect(ctx.position()?.page).toBe(destination?.page);
    expect(ctx.position()?.x).toBeCloseTo(destination?.x ?? 0, 1);
    expect(ctx.position()?.y).toBeCloseTo(destination?.y ?? 0, 1);
  });

  it("双页放大阅读时保留横向位置，同页横移也入历史", () => {
    const ctx = setup();
    ctx.stage.updateSettings({ spread: "odd", zoom: { level: 2 } });
    ctx.stage.reveal(0, {
      rect: { x: 180, y: 300, width: 0, height: 0 },
      align: { x: "start", y: "start" },
      behavior: "instant",
    });
    const origin = ctx.position();
    ctx.navigation.record(0, origin?.y, 400);
    ctx.stage.reveal(0, {
      rect: { x: 400, y: origin?.y ?? 0, width: 0, height: 0 },
      align: { x: "start", y: "start" },
      behavior: "instant",
    });
    vi.useFakeTimers();
    ctx.navigation.back();
    vi.advanceTimersByTime(1000);
    expect(ctx.position()?.x).toBeCloseTo(origin?.x ?? 0, 1);
    expect(ctx.position()?.y).toBeCloseTo(origin?.y ?? 0, 1);
  });

  it("无页码全文搜索命中后记录跳转历史，未命中返回 not_found，取消返回 cancelled", async () => {
    const ctx = setup();
    const found = await ctx.navigation.toTextSearch("target citation appears here");
    expect(found).toBe("found");
    expect(ctx.history().entries.length).toBe(2);
    expect(ctx.history().entries.at(-1)?.y).toBeGreaterThan(600);

    const missing = await ctx.navigation.toTextSearch("phrase definitely absent from fixture");
    expect(missing).toBe("not_found");

    const pending = ctx.navigation.toTextSearch("alpha beta");
    ctx.navigation.cancel();
    expect(await pending).toBe("cancelled");
  });
});
