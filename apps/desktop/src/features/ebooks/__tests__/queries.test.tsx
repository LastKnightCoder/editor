import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => {
  const invoke = vi.fn();
  window.electron = {
    platform: "darwin",
    invoke,
    on: vi.fn(),
    off() {},
    send() {},
    sendLog() {},
    getZoomFactor: () => 1,
  };
  return { active: "a.db", invoke, on: window.electron.on };
});
vi.mock("@/features/pdfs/queries", () => ({
  useDatabaseReady: () => ({ database: boundary.active, ready: true }),
}));

import { EHighlightColor } from "@/types";
import { queryClient as appClient } from "@/queryClient";
import { useEbookAnnotations } from "../queries";
import { rememberDatabaseConnection } from "@/services/command-context";

let client: QueryClient;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  boundary.active = "a.db";
  rememberDatabaseConnection({ databaseName: "a.db", connectionId: "a-connection" });
  boundary.invoke.mockReset().mockImplementation(async (channel, input) => {
    if (channel === "ebook:get-annotations") return [];
    if (channel === "ebook:add-annotation") return { ...input, id: input.id ?? 9 };
    throw new Error(`Unexpected IPC ${channel}`);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  appClient.clear();
  host.remove();
});

it("切库后触发旧撤销回调仍固定来源连接，不污染新库缓存", async () => {
  let current!: ReturnType<typeof useEbookAnnotations>;
  const Probe = () => {
    current = useEbookAnnotations(1);
    return null;
  };
  const render = async () =>
    act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>
      );
    });
  await render();
  await act(async () => {
    await vi.waitFor(() => expect(current.loading).toBe(false));
  });
  const undo = current.add;
  boundary.active = "b.db";
  rememberDatabaseConnection({ databaseName: "b.db", connectionId: "b-connection" });
  await render();
  await act(async () => {
    await vi.waitFor(() => expect(current.loading).toBe(false));
  });
  await act(async () => {
    await undo({
      id: 3,
      bookId: 1,
      cfi: "epubcfi(/6/2!/4/2)",
      quoteText: "source A",
      spineIndex: 0,
      chapterTitle: "",
      progress: 0,
      quoteContext: {},
      color: EHighlightColor.Yellow,
      style: "highlight",
      notes: [],
    });
  });
  const call = boundary.invoke.mock.calls.find(([channel]) => channel === "ebook:add-annotation");
  expect(call?.at(-1)).toMatchObject({
    toolDatabaseName: "a.db",
    toolDatabaseConnection: "a-connection",
  });
  expect(current.annotations).toEqual([]);
});

it("标注或元数据通知不使同版本的整书字节缓存失效", async () => {
  const file = ["ebooks", "file", "a.db", 1, 10];
  const detail = ["ebooks", "detail", "a.db", 1];
  appClient.setQueryData(file, { bytes: new Uint8Array([1]) });
  appClient.setQueryData(detail, { id: 1 });
  const listener = vi
    .mocked(boundary.on)
    .mock.calls.find(([channel]) => channel === "ebook:changed")?.[1];
  if (!listener) throw new Error("missing ebook notification");
  listener({}, { databaseName: "a.db" });
  expect(appClient.getQueryState(file)?.isInvalidated).toBe(false);
  expect(appClient.getQueryState(detail)?.isInvalidated).toBe(true);
});
