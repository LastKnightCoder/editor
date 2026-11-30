import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VideoNoteItem } from "@/types";
import { useVideoNoteItemUpdates } from "../useNoteSharing";
import { queryClient } from "@/queryClient";
import { videoSourceKeys } from "@/editor-extensions/video-ref/queries";

const wire = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: unknown, payload: { databaseName: string; videoNoteItemId: number }) => unknown
  >(),
  read: vi.fn(),
}));
vi.mock("@/electron", () => ({
  on: (
    channel: string,
    listener: (
      event: unknown,
      payload: { databaseName: string; videoNoteItemId: number }
    ) => unknown
  ) => {
    wire.handlers.set(channel, listener);
  },
  off: (channel: string, listener: unknown) => {
    if (wire.handlers.get(channel) === listener) wire.handlers.delete(channel);
  },
  invoke: vi.fn(),
  isElectron: false,
  platform: "web",
}));
vi.mock("@/services/open-content", () => ({ openEntity: vi.fn() }));
vi.mock("@/commands/video-note-item", () => ({ getVideoNoteItemById: wire.read }));
vi.mock("@/stores/useSettingStore", () => ({
  default: Object.assign(
    (select: (state: unknown) => unknown) =>
      select({ setting: { database: { active: "library" } } }),
    { getState: () => ({ setting: { database: { active: "library" } } }) }
  ),
}));

let root: Root | undefined;
let host: HTMLDivElement;
const updates: string[] = [];
function View({ id }: { id: number }) {
  useVideoNoteItemUpdates(id, item => {
    updates.push(item.title);
  });
  return null;
}
function deferred() {
  let resolve: (item: VideoNoteItem) => void = () => {
    throw new Error("尚未建立读取");
  };
  const promise = new Promise<VideoNoteItem>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
const item = (title: string): VideoNoteItem => ({
  id: 1,
  videoNoteId: 7,
  contentId: 42,
  title,
  createTime: 1,
  updateTime: 2,
});
function emit(channel = "video-note-item:updated", databaseName = "library.db") {
  const handler = wire.handlers.get(channel);
  if (!handler) throw new Error(`缺少事件订阅 ${channel}`);
  return handler({}, { databaseName, videoNoteItemId: 1 });
}
beforeEach(() => {
  wire.read.mockReset();
  updates.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
  queryClient.clear();
});
const mount = (id = 7) => act(async () => root?.render(<View id={id} />));

it("标题回读乱序时只应用最新结果，旧资料库事件不触发读取", async () => {
  await mount();
  await act(async () => {
    await emit("video-note-item:updated", "other");
  });
  expect(wire.read).not.toHaveBeenCalled();
  const first = deferred(),
    second = deferred(),
    third = deferred();
  wire.read
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise);
  const a = emit(),
    b = emit();
  await act(async () => {
    second.resolve(item("second"));
    await b;
  });
  const c = emit();
  await act(async () => {
    first.resolve(item("first"));
    third.resolve(item("third"));
    await Promise.all([a, c]);
  });
  expect(updates).toEqual(["second", "third"]);
});

it("切换视频或卸载后不把迟到标题写入新宿主，并清理事件订阅", async () => {
  await mount();
  const old = deferred();
  wire.read.mockReturnValueOnce(old.promise);
  const reading = emit();
  await mount(8);
  await act(async () => {
    old.resolve(item("obsolete"));
    await reading;
  });
  expect(updates).toEqual([]);
  await act(async () => root?.unmount());
  root = undefined;
  expect(wire.handlers.has("video-note-item:updated")).toBe(false);
});

it("重新关联事件使同库全部来源查询失效，不污染其他库的缓存", () => {
  const source = { sourceId: "source", kind: "video-note" as const, entityId: "video" };
  const current = videoSourceKeys.status("library", source),
    other = videoSourceKeys.status("other", source);
  queryClient.setQueryData(current, { state: "deleted" });
  queryClient.setQueryData(other, { state: "deleted" });
  emit("video-source:updated");
  expect(queryClient.getQueryState(current)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
});

it.skipIf(process.env.TAU_VIDEO_NOTE_STRESS !== "1")(
  "一千次标题广播逆序返回后只应用最后一次标题",
  async () => {
    await mount();
    const reads = Array.from({ length: 1000 }, () => deferred());
    for (const read of reads) wire.read.mockReturnValueOnce(read.promise);
    const pending = reads.map(() => emit());
    await act(async () => {
      for (let index = reads.length - 1; index >= 0; index--)
        reads[index].resolve(item(String(index)));
      await Promise.all(pending);
    });
    expect(updates).toEqual(["999"]);
  },
  60_000
);
