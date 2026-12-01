import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ResolvedVideo, VideoList } from "@tau/plugins";
import { useOnlineVideoBatch, type OnlineVideoBatchTarget } from "../useOnlineVideoBatch";

const call = vi.hoisted(() => vi.fn());
vi.mock("@/commands/plugin-video", () => ({ callPluginVideo: call }));

const list: VideoList = {
  title: "课程",
  label: "合集",
  items: [0, 1, 2].map(index => ({ title: `第 ${index} 集`, url: `https://video.test/${index}` })),
};
const info: ResolvedVideo = {
  title: "视频",
  variants: [{ label: "默认", ref: { quality: 64 } }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root | undefined;
let batch: ReturnType<typeof useOnlineVideoBatch>;
async function mount(target: OnlineVideoBatchTarget) {
  function View() {
    batch = useOnlineVideoBatch("provider", "提供方", target);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root?.render(<View />));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  call.mockReset();
});

it("重置后迟到的初始化不能写入、关闭或解锁新任务", async () => {
  const oldStart = deferred<Awaited<ReturnType<OnlineVideoBatchTarget["start"]>>>();
  const resolving = deferred<ResolvedVideo>();
  const writes: number[] = [],
    finished: number[] = [];
  let starts = 0;
  call.mockReturnValue(resolving.promise);
  await mount({
    start: async () => {
      if (starts++ === 0) return oldStart.promise;
      return async (_selection, index) => {
        writes.push(index);
      };
    },
    finish: added => {
      finished.push(added);
    },
  });
  let oldRun!: Promise<void>, newRun!: Promise<void>;
  await act(async () => {
    oldRun = batch.run(list, [0]);
  });
  await act(async () => batch.reset());
  await act(async () => {
    newRun = batch.run(list, [1]);
  });
  await act(async () => {
    oldStart.resolve(async () => {
      throw new Error("旧任务不应写入");
    });
    await oldRun;
  });
  expect(batch.running).toBe(true);
  expect([...batch.rows.keys()]).toEqual([1]);
  expect(finished).toEqual([]);
  await act(async () => {
    resolving.resolve(info);
    await newRun;
  });
  expect(writes).toEqual([1]);
  expect(finished).toEqual([1]);
});

it("重复启动不并发写入，重试只处理失败项且结束回调只执行一次", async () => {
  const start = deferred<Awaited<ReturnType<OnlineVideoBatchTarget["start"]>>>();
  const writes: number[] = [],
    finished: number[] = [];
  let starts = 0,
    fail = true;
  call.mockImplementation(async ({ url }) => {
    if (url.endsWith("/1") && fail) throw new Error("暂不可用");
    return info;
  });
  await mount({
    start: async () => {
      starts++;
      return start.promise;
    },
    finish: added => {
      finished.push(added);
    },
  });
  let first!: Promise<void>;
  await act(async () => {
    first = batch.run(list, [0, 1, 2]);
    void batch.run(list, [0, 1, 2]);
  });
  await act(async () => {
    start.resolve(async (_selection, index) => {
      writes.push(index);
    });
    await first;
  });
  expect(starts).toBe(1);
  expect(writes).toEqual([0, 2]);
  expect(batch.rows.get(1)?.status).toBe("failed");
  expect(finished).toEqual([]);
  fail = false;
  await act(async () => batch.run(list, [1]));
  await act(async () => {
    batch.finish();
    batch.finish();
    void batch.run(list, [1]);
  });
  expect(writes).toEqual([0, 2, 1]);
  expect([...batch.rows.values()].every(row => row.status === "done")).toBe(true);
  expect(finished).toEqual([3]);
});

it("停止等待当前写入结束，保留成功项且不再解析下一项", async () => {
  const writing = deferred<void>();
  const writes: number[] = [],
    finished: number[] = [];
  call.mockResolvedValue(info);
  await mount({
    start: async () => async (_selection, index) => {
      await writing.promise;
      writes.push(index);
    },
    finish: added => {
      finished.push(added);
    },
  });
  let running!: Promise<void>;
  await act(async () => {
    running = batch.run(list, [0, 1]);
  });
  await act(async () => batch.stop());
  expect(finished).toEqual([]);
  await act(async () => {
    writing.resolve();
    await running;
  });
  expect(writes).toEqual([0]);
  expect(call.mock.calls.map(([request]) => request.url)).toEqual([list.items[0].url]);
  expect(finished).toEqual([1]);
});

it("卸载后丢弃迟到解析，不写入或触发结束回调", async () => {
  const resolving = deferred<ResolvedVideo>();
  const writes: number[] = [],
    finished: number[] = [];
  call.mockReturnValue(resolving.promise);
  await mount({
    start: async () => async (_selection, index) => {
      writes.push(index);
    },
    finish: added => {
      finished.push(added);
    },
  });
  let running!: Promise<void>;
  await act(async () => {
    running = batch.run(list, [0, 1]);
  });
  await act(async () => root?.unmount());
  root = undefined;
  await act(async () => {
    resolving.resolve(info);
    await running;
  });
  expect(writes).toEqual([]);
  expect(finished).toEqual([]);
});
