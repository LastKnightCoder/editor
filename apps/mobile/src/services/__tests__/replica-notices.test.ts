import { afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
const events = vi.hoisted(() => ({
  deliver: undefined as ((event: { payload: unknown }) => void) | undefined,
  stop: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_: string, callback: typeof events.deliver) => {
    events.deliver = callback;
    return events.stop;
  }),
}));
import { subscribeReplicaNotices } from "../replica-notices";
import { setActiveDatabase } from "../database-runtime";

afterEach(() => {
  events.deliver = undefined;
  events.stop.mockClear();
  setActiveDatabase("");
});

it("原查询保持旧数据，接收期间的新提交在进行中的读取完成后继续追上，失效作用域不再刷新", async () => {
  setActiveDatabase("library");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  let reads = 0;
  let finish: ((value: string) => void) | undefined;
  const observer = new QueryObserver(client, {
    queryKey: ["facts"],
    initialData: "visible original",
    queryFn: async () => {
      reads++;
      if (reads === 2)
        return new Promise<string>(resolve => {
          finish = resolve;
        });
      return reads === 1 ? "subscription recovered" : "latest durable commit";
    },
  });
  const unsubscribe = observer.subscribe(() => undefined);
  const stop = await subscribeReplicaNotices(
    { database: "library", generation: "generation", version: 0 },
    client
  );
  const notice = (payload: unknown) => events.deliver?.({ payload });
  try {
    await vi.waitFor(() => expect(client.getQueryData(["facts"])).toBe("subscription recovered"));
    for (const payload of [
      null,
      {},
      { database: "other", generation: "generation", tables: ["facts"] },
      { database: "library", generation: "old", tables: ["facts"] },
    ])
      notice(payload);
    await Promise.resolve();
    expect(reads).toBe(1);
    const committed = { database: "library", generation: "generation", tables: ["facts"] };
    notice(committed);
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(client.getQueryData(["facts"])).toBe("subscription recovered");
    notice(committed);
    if (!finish) throw new Error("pending native read absent");
    finish("earlier durable commit");
    await vi.waitFor(() => expect(client.getQueryData(["facts"])).toBe("latest durable commit"));
    expect(reads).toBe(3);
    setActiveDatabase("other");
    notice(committed);
    await Promise.resolve();
    expect(reads).toBe(3);
    stop();
    expect(events.stop).toHaveBeenCalledOnce();
    setActiveDatabase("library");
    notice(committed);
    await Promise.resolve();
    expect(reads).toBe(3);
  } finally {
    stop();
    unsubscribe();
    client.clear();
  }
});
