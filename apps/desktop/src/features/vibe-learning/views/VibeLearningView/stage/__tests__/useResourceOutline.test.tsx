import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VLResourceOutlineItem } from "@/types/vibe-learning";
import { useResourceOutline } from "../useResourceOutline";

type Result = Awaited<ReturnType<typeof import("@/commands/vibe-learning").getVLResourceOutlines>>;
type Update = { mainDbName: string; projectId: number; resourceId?: number };
const boundary = vi.hoisted(() => ({
  read: vi.fn<() => Promise<Result>>(),
  listeners: new Set<(_event: unknown, update: Update) => void>(),
}));
vi.mock("@/commands/vibe-learning", () => ({ getVLResourceOutlines: boundary.read }));
vi.mock("@/electron", () => ({
  on: (_event: string, listener: (_event: unknown, update: Update) => void) =>
    boundary.listeners.add(listener),
  off: (_event: string, listener: (_event: unknown, update: Update) => void) =>
    boundary.listeners.delete(listener),
}));

let root: Root;
let host: HTMLDivElement;
let current: ReturnType<typeof useResourceOutline>;
function View({ database = "a.db", resourceId = 7, enabled = true }) {
  current = useResourceOutline({ mainDbName: database, projectId: 1, resourceId, enabled });
  return null;
}
function page(title: string, nextSection?: number): Result {
  const outline: VLResourceOutlineItem = {
    resourceId: 7,
    resourceName: "lecture",
    resourceType: "audio",
    totalChars: 9000,
    totalLines: 30,
    mode: "transcript",
    sections: [
      {
        level: 1,
        title,
        headingPath: title,
        startLine: 1,
        endLine: 10,
        charCount: 3000,
        timeMs: 0,
      },
    ],
    ...(nextSection === undefined ? {} : { nextSection, truncated: true }),
  };
  return { success: true, totalChars: 9000, resources: [outline] };
}
function updated(update: Update = { mainDbName: "a", projectId: 1, resourceId: 7 }) {
  for (const listener of boundary.listeners) listener(undefined, update);
}
beforeEach(() => {
  vi.useFakeTimers();
  boundary.read.mockReset();
  boundary.listeners.clear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  expect(boundary.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  host.remove();
});

it("目录受输出预算截断时沿游标取齐，取齐前不发布半份目录", async () => {
  const tail = Promise.withResolvers<Result>();
  boundary.read.mockResolvedValueOnce(page("Introduction", 1)).mockReturnValueOnce(tail.promise);
  await act(async () => root.render(<View />));
  expect(current.outline).toBeNull();
  expect(current.loading).toBe(true);
  expect(boundary.read).toHaveBeenLastCalledWith(expect.objectContaining({ startSection: 1 }));
  await act(async () => tail.resolve(page("Final chapter")));
  expect(current.outline?.sections.map(section => section.title)).toEqual([
    "Introduction",
    "Final chapter",
  ]);
  expect(current.loading).toBe(false);
});

it("同资料刷新完成后，迟到的旧分页响应不能覆写新目录", async () => {
  const oldTail = Promise.withResolvers<Result>();
  boundary.read
    .mockResolvedValueOnce(page("Old introduction", 1))
    .mockReturnValueOnce(oldTail.promise);
  await act(async () => root.render(<View />));
  boundary.read.mockResolvedValueOnce(page("Current chapter"));
  await act(async () => {
    updated();
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(current.outline?.sections.map(section => section.title)).toEqual(["Current chapter"]);
  await act(async () => oldTail.resolve(page("Old final chapter")));
  expect(current.outline?.sections.map(section => section.title)).toEqual(["Current chapter"]);
});

it("更新事件在防抖等待期间就使旧响应失效", async () => {
  const old = Promise.withResolvers<Result>();
  boundary.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page("Current"));
  await act(async () => root.render(<View />));
  await act(async () => {
    updated();
    old.resolve(page("Stale"));
  });
  expect(current.outline).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(120));
  expect(current.outline?.sections[0].title).toBe("Current");
});

it("跨库切换屏蔽旧响应，其他项目或资料事件不触发刷新，停用清理待执行任务", async () => {
  const old = Promise.withResolvers<Result>();
  boundary.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page("New library"));
  await act(async () => root.render(<View />));
  await act(async () => {
    updated({ mainDbName: "a", projectId: 2 });
    updated({ mainDbName: "a", projectId: 1, resourceId: 8 });
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(boundary.read).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<View database="b.db" />));
  await act(async () => old.resolve(page("Old library")));
  expect(current.outline?.sections[0].title).toBe("New library");
  await act(async () => updated({ mainDbName: "b", projectId: 1 }));
  await act(async () => root.render(<View database="b.db" enabled={false} />));
  expect(current.outline).toBeNull();
  expect(current.loading).toBe(false);
});

it("分页游标不前进时失败退出，不发布不完整目录或无限请求", async () => {
  boundary.read.mockResolvedValue(page("Broken page", 0));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await act(async () => root.render(<View />));
    expect(current.outline).toBeNull();
    expect(current.loading).toBe(false);
    expect(boundary.read).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});
