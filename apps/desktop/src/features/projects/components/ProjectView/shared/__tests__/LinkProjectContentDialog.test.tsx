import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Menu } from "@tau/ui";
import { projectsTranslator } from "@/features/projects/i18n";
import { rememberDatabaseConnection } from "@/services/command-context";
import type { EntityCandidate } from "@/types";
import { LinkProjectContentDialog } from "../LinkProjectContentDialog";
import { buildAddMenuItems, projectContentLinkSource } from "../constants/menuItems";
import { renderMenuEntries } from "../menuEntries";

const { ipc, search } = vi.hoisted(() => {
  const ipc = vi.fn(),
    search = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { invoke: ipc, on: vi.fn(), off: vi.fn() },
  });
  return { ipc, search };
});
vi.mock("@/commands", () => ({ searchEntities: search }));
vi.mock("electron");

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let candidate: EntityCandidate;
const linked = vi.fn();
const t = projectsTranslator.t;
beforeEach(() => {
  rememberDatabaseConnection({ databaseName: "links.db", connectionId: "original" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  candidate = {
    id: 81,
    contentId: 91,
    kind: "article",
    title: "用户原内容",
    meta: "",
    excerpt: "",
    time: 1,
  };
  search.mockImplementation(async () => [candidate]);
  ipc.mockImplementation(async (channel: string) => {
    if (channel === "project:mutate-document")
      return { documentId: 111, contentId: 91, changed: true };
    if (channel === "get-project-item") return { id: 7, children: [111], projects: [5] };
    throw new Error(`未处理的传输：${channel}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  linked.mockReset();
  ipc.mockReset();
  search.mockReset();
  vi.restoreAllMocks();
});

function Harness({ parentId }: { parentId: number }) {
  const [sourceType, setSourceType] = useState<"article" | "document" | null>(null);
  return (
    <QueryClientProvider client={client}>
      <Menu
        trigger={
          <button type="button" data-open>
            打开菜单
          </button>
        }
      >
        {renderMenuEntries(buildAddMenuItems(t, []), key =>
          setSourceType(projectContentLinkSource(key))
        )}
      </Menu>
      {sourceType && (
        <LinkProjectContentDialog
          sourceType={sourceType}
          databaseName="links.db"
          projectId={5}
          parentId={parentId}
          onClose={() => setSourceType(null)}
          onLinked={linked}
        />
      )}
    </QueryClientProvider>
  );
}

async function open(sourceType: "article" | "document", parentId: number) {
  candidate = { ...candidate, kind: sourceType === "article" ? "article" : "project_item" };
  await act(async () => root.render(<Harness parentId={parentId} />));
  const trigger = document.querySelector<HTMLButtonElement>("[data-open]");
  if (!trigger) throw new Error("菜单触发器未挂载");
  await act(async () => trigger.click());
  const label = t(sourceType === "article" ? "link.article" : "link.document");
  await act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node =>
      node.textContent?.includes(label)
    );
    if (!item) throw new Error(`关联操作不可用：${sourceType}`);
    item.click();
  });
  await act(async () => {
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
  });
}
async function select() {
  const row = document.querySelector<HTMLElement>('[role="option"]');
  if (!row) throw new Error("候选内容未加载");
  await act(async () => row.click());
}

it.each([
  ["article", 0],
  ["article", 7],
  ["document", 0],
  ["document", 7],
] as const)(
  "添加菜单可将 %s 关联到父目录 %i，使用原库身份并在成功后刷新",
  async (sourceType, parentId) => {
    await open(sourceType, parentId);
    await select();
    await vi.waitFor(() => expect(linked).toHaveBeenCalledTimes(1));
    const call = ipc.mock.calls.find(([channel]) => channel === "project:mutate-document");
    expect(call?.[1]).toEqual({
      action: "link",
      position: { projectId: 5, parentId },
      sourceType,
      sourceId: candidate.id,
    });
    expect(call?.[2]).toMatchObject({
      toolDatabaseName: "links.db",
      toolDatabaseConnection: "original",
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }
);

it("保存尚未完成时保留选择器，失败后可以重试而不提前关闭", async () => {
  let reject: (error: Error) => void = () => undefined;
  const pending = new Promise<never>((_resolve, fail) => {
    reject = fail;
  });
  ipc.mockImplementationOnce(async () => pending);
  await open("article", 0);
  await select();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(linked).not.toHaveBeenCalled();
  await act(async () => reject(new Error("关联目录已变化")));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await select();
  await vi.waitFor(() => expect(linked).toHaveBeenCalledTimes(1));
});

it("选择器打开后连接被替换时拒绝使用旧候选编号写入新库", async () => {
  await open("article", 0);
  await act(async () =>
    rememberDatabaseConnection({ databaseName: "links.db", connectionId: "replacement" })
  );
  await select();
  expect(ipc.mock.calls.filter(([channel]) => channel === "project:mutate-document")).toEqual([]);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("原连接的写入结果迟到时不刷新替换后的资料库", async () => {
  let resolve: (value: object) => void = () => undefined;
  ipc.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      })
  );
  await open("document", 0);
  await select();
  await act(async () => {
    rememberDatabaseConnection({ databaseName: "links.db", connectionId: "replacement" });
    resolve({ documentId: 111, contentId: 91, changed: true });
  });
  expect(linked).not.toHaveBeenCalled();
});
