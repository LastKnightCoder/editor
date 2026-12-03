import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CommandScope } from "@/services/command-context";
import { EProjectItemType, type ProjectItem } from "@/types";
import useSettingStore from "@/stores/useSettingStore";
import { defaultProjectItemEventBus } from "@/utils/event-bus";
import { getProjectItemById } from "@/commands";
import { useItemUpdateListener } from "../useItemUpdateListener";

const { handlers, scope } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<void>>(),
  scope: { current: { databaseName: "a", connectionId: "a-1" } as CommandScope },
}));
vi.mock("electron");
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<typeof import("@/electron")>()),
  on: (channel: string, callback: (...args: unknown[]) => Promise<void>) =>
    handlers.set(channel, callback),
  off: (channel: string) => handlers.delete(channel),
}));
vi.mock("@/services/command-context", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/command-context")>()),
  currentCommandScope: () => scope.current,
}));
vi.mock("@/commands", () => ({
  getCardById: vi.fn(),
  findOneArticle: vi.fn(),
  getProjectItemById: vi.fn(),
  getContentById: vi.fn(),
}));

const item = (title: string): ProjectItem => ({
  id: 1,
  title,
  content: [],
  contentId: 10,
  createTime: 1,
  updateTime: 1,
  children: [],
  parents: [],
  projects: [7],
  refType: "",
  refId: 0,
  whiteboardContentId: 0,
  projectItemType: EProjectItemType.Document,
  count: 0,
});
const deferred = () => {
  let resolve: (value: ProjectItem) => void = () => undefined;
  const promise = new Promise<ProjectItem>(finish => {
    resolve = finish;
  });
  return { promise, resolve };
};
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let received: string[];
const initial = useSettingStore.getState().setting;
function Probe() {
  useItemUpdateListener();
  return null;
}
const notify = () =>
  handlers.get("project-item:updated")!({}, { projectItemId: 1, databaseName: "a" });
beforeEach(async () => {
  scope.current = { databaseName: "a", connectionId: "a-1" };
  useSettingStore.setState({
    setting: { ...initial, database: { ...initial.database, active: "a" } },
  });
  received = [];
  defaultProjectItemEventBus
    .createEditor()
    .subscribeToOtherEditors("project-item:updated", event =>
      received.push(event.projectItem.title)
    );
  client = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  defaultProjectItemEventBus.clear();
  handlers.clear();
  vi.clearAllMocks();
  useSettingStore.setState({ setting: initial });
});

it("回读尚未完成时连接换代，旧结果不会广播到新连接", async () => {
  const pending = deferred();
  vi.mocked(getProjectItemById).mockReturnValueOnce(pending.promise);
  const reading = notify();
  scope.current = { databaseName: "a", connectionId: "a-2" };
  pending.resolve(item("旧连接"));
  await reading;
  expect(received).toEqual([]);
});

it("同一条目的回读乱序完成时只分发最新请求的结果", async () => {
  const first = deferred(),
    second = deferred();
  vi.mocked(getProjectItemById)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const oldRead = notify(),
    newRead = notify();
  second.resolve(item("新标题"));
  await newRead;
  first.resolve(item("旧标题"));
  await oldRead;
  expect(received).toEqual(["新标题"]);
});

it.runIf(process.env.TAU_PROJECT_TREE_STRESS === "1")(
  "千次通知逆序返回后只分发最后一份结果且没有通知回声",
  async () => {
    const pending = Array.from({ length: 1000 }, deferred);
    for (const request of pending)
      vi.mocked(getProjectItemById).mockReturnValueOnce(request.promise);
    const reads = pending.map(() => notify());
    for (let index = pending.length - 1; index >= 0; index--)
      pending[index].resolve(item(`标题 ${index}`));
    await Promise.all(reads);
    expect(received).toEqual(["标题 999"]);
    expect(getProjectItemById).toHaveBeenCalledTimes(pending.length);
  }
);

it("PDF 与项目写通知只失效所属资料库的集合和项目树", async () => {
  const keys = [
    ["pdfs", "library", "a"],
    ["projects", "detail", 7],
    ["projects", "tree", 7, "a", "old"],
  ] as const;
  for (const key of keys) client.setQueryData(key, { cached: true });
  const pdfUpdated = handlers.get("pdf:updated");
  const projectUpdated = handlers.get("project:updated");
  if (!pdfUpdated || !projectUpdated) throw new Error("集合变化监听未安装");
  await pdfUpdated({}, { databaseName: "other" });
  expect(client.getQueryState(keys[0])?.isInvalidated).toBe(false);
  await pdfUpdated({}, { databaseName: "a.db" });
  await projectUpdated({}, { databaseName: "a.db", projectId: 7 });
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});
