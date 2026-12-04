import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolDefinition } from "@/types/tool";
import { useVibeLearningChat } from "../useVibeLearningChat";
const boundary = vi.hoisted(() => ({ tools: [] as ToolDefinition[], read: vi.fn() }));
vi.mock("@/tools", () => ({
  default: {
    registerScopedTools: (_scope: string, _label: string, tools: ToolDefinition[]) => {
      boundary.tools = tools;
    },
    unregisterSource: vi.fn(),
  },
}));
vi.mock("@/features/mcp/metadata.binding", () => ({ mcpMetadataT: () => "Notebook" }));
vi.mock("../chat/productTools", () => ({ createVibeLearningProductTools: () => [] }));
vi.mock("@/commands", () => ({
  getVLResourceOutlines: vi.fn().mockResolvedValue({ success: true, totalChars: 0, resources: [] }),
  getVLResourcesByProjectId: boundary.read,
  grepVLResourceContent: vi.fn(),
  readVLResourceContent: vi.fn(),
  readVLResourceLines: vi.fn(),
  readVLResourceRange: vi.fn(),
  searchVLContent: vi.fn(),
}));
let root: Root;
let host: HTMLDivElement;
let projectId = 7;
function Harness({ ids, database = "a" }: { ids: number[]; database?: string }) {
  useVibeLearningChat(projectId, database, ids);
  return null;
}
const snapshot = () => {
  const tool = boundary.tools[0];
  if (!tool) throw new Error("工具尚未注册");
  return tool;
};
const invoke = (tool: ToolDefinition) => tool.executor({ operation: "list" });
beforeEach(() => {
  projectId += 1;
  boundary.read.mockReset();
  boundary.read.mockResolvedValue([{ id: 1 }, { id: 2 }]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

it("重挂载后收窄范围仍撤销上一实例和在途查询的权限", async () => {
  await act(async () => root.render(<Harness key="before" ids={[1, 2]} />));
  const original = snapshot();
  let finish: ((resources: unknown) => void) | undefined;
  boundary.read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const pending = invoke(original);
  await act(async () => root.render(<Harness key="after" ids={[2]} />));
  finish?.([{ id: 1 }, { id: 2 }]);
  expect(await pending).toMatchObject({ isCancelled: true });
  expect(await invoke(original)).toMatchObject({ isCancelled: true });
  expect(await invoke(snapshot())).toMatchObject({
    content: expect.stringContaining('"resourceId":2'),
  });
});

it("范围 A 到 B 再回到 A 时新身份不会复用已撤销的原生会话快照", async () => {
  await act(async () => root.render(<Harness ids={[1, 2]} />));
  const original = snapshot();
  await act(async () => root.render(<Harness ids={[2]} />));
  const narrowed = snapshot();
  await act(async () => root.render(<Harness ids={[1, 2]} />));
  const returned = snapshot();
  expect(returned.executionIdentity).not.toBe(original.executionIdentity);
  expect(returned.executionIdentity).not.toBe(narrowed.executionIdentity);
  expect(await invoke(original)).toMatchObject({ isCancelled: true });
  expect(await invoke(returned)).not.toMatchObject({ isCancelled: true });
});

it("同一资料库别名共享撤销策略，不同数据库的范围相互隔离", async () => {
  await act(async () => root.render(<Harness ids={[1, 2]} />));
  const original = snapshot();
  await act(async () => root.render(<Harness ids={[2]} database="b" />));
  const otherDatabase = snapshot();
  expect(await invoke(original)).not.toMatchObject({ isCancelled: true });
  await act(async () => root.render(<Harness ids={[2]} database="a.db" />));
  expect(await invoke(original)).toMatchObject({ isCancelled: true });
  expect(await invoke(otherDatabase)).not.toMatchObject({ isCancelled: true });
});

it("仅重挂载相同范围不撤销后台会话", async () => {
  await act(async () => root.render(<Harness key="before" ids={[1, 2]} />));
  const original = snapshot();
  await act(async () => root.render(<Harness key="after" ids={[2, 1]} />));
  expect(snapshot().executionIdentity).toBe(original.executionIdentity);
  expect(await invoke(original)).not.toMatchObject({ isCancelled: true });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

// 会话持有执行器快照；仅替换注册表曾让后续轮次继续使用旧白名单。
it("范围变化使旧快照失效，新快照只返回新范围，重排相同范围不更换身份", async () => {
  await act(async () => root.render(<Harness ids={[1, 2]} />));
  const original = snapshot();
  await act(async () => root.render(<Harness ids={[2]} />));
  const narrowed = snapshot();
  expect(narrowed.executionIdentity).not.toBe(original.executionIdentity);
  expect(await invoke(original)).toMatchObject({ isCancelled: true });
  const result = await invoke(narrowed);
  if (!result || typeof result !== "object") throw new Error("没有查询结果");
  expect(
    JSON.parse(result.content).resources.map(
      (resource: { resourceId: number }) => resource.resourceId
    )
  ).toEqual([2]);
  await act(async () => root.render(<Harness ids={[2, 1]} />));
  const expanded = snapshot();
  await act(async () => root.render(<Harness ids={[1, 2]} />));
  expect(snapshot().executionIdentity).toBe(expanded.executionIdentity);
});
it("在途查询完成前范围已变化时丢弃旧查询正文", async () => {
  await act(async () => root.render(<Harness ids={[1, 2]} />));
  let finish: ((resources: unknown) => void) | undefined;
  boundary.read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const pending = invoke(snapshot());
  await act(async () => root.render(<Harness ids={[]} />));
  finish?.([{ id: 1 }, { id: 2 }]);
  expect(await pending).toMatchObject({ isCancelled: true });
  const result = await invoke(snapshot());
  if (!result || typeof result !== "object") throw new Error("没有查询结果");
  expect(JSON.parse(result.content).resources).toEqual([]);
});
