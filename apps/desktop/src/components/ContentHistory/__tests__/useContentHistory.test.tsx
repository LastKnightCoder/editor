import { Activity, StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentHistoryEntry, DocumentHistoryPreview } from "@tau/collaboration";
import { useContentHistory, type ContentHistoryController } from "../useContentHistory";

const native = vi.hoisted(() => ({ list: vi.fn(), preview: vi.fn(), apply: vi.fn() }));
vi.mock("@/commands/contracts/collaboration", () => {
  const api = {
    historyList: { call: native.list },
    historyPreview: { call: native.preview },
    historyApply: { call: native.apply },
  };
  return { collaborationCommands: api, localContentCommands: api };
});
vi.mock("@/page/PageProvider", () => ({ useOverlayDismiss: () => undefined }));

const rows: DocumentHistoryEntry[] = [
  { sequence: 2, operationId: "op-2", actorId: "a", actorName: "作者", time: 2000, kind: "edit" },
  { sequence: 1, operationId: "op-1", actorId: "a", actorName: "作者", time: 1000, kind: "edit" },
];

const previewOf = (sequence: number): DocumentHistoryPreview => ({
  entry: rows.find(row => row.sequence === sequence) ?? rows[0],
  value: { title: "标题", bannerBg: "", bannerPosition: "0.5", content: [] },
  contracts: {},
  changes: [
    {
      kind: "insert",
      blockId: `block-${sequence}`,
      after: { type: "paragraph", children: [{ text: "新增内容" }] },
    },
  ],
  headRevision: "a".repeat(64),
  canRestore: true,
  canUndo: true,
});

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let controller: ContentHistoryController | undefined;
const getEditor = () => undefined;

function Probe({ id }: { id: string }) {
  controller = useContentHistory({ sharedDocumentId: id, getEditor });
  return null;
}

const current = () => {
  if (!controller) throw new Error("历史控制器未挂载");
  return controller;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  controller = undefined;
  native.list.mockResolvedValue(rows);
  native.preview.mockImplementation(async (_id, sequence) => previewOf(sequence));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.useRealTimers();
});

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}

describe("useContentHistory 取消选中与切页收敛", () => {
  it("首条记录支持 clearSelection 取消正文着色，重开后恢复默认选中最新记录", async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe id="doc-1" />
        </QueryClientProvider>
      )
    );

    await act(async () => current().open());
    await settle();
    expect(current().isOpen).toBe(true);
    expect(current().selected).toBe(2);
    expect(current().editorProps.decorate).toBeTypeOf("function");

    // 再次点击首条调用 clearSelection：不能回退选中 rows[0]，必须清除装饰
    await act(async () => current().clearSelection());
    await settle();
    expect(current().isOpen).toBe(true);
    expect(current().selected).toBeUndefined();
    expect(current().editorProps.decorate).toBeUndefined();

    // 关闭后重新打开，默认重新选中最新一条
    await act(async () => current().close());
    await act(async () => current().open());
    await settle();
    expect(current().selected).toBe(2);
    expect(current().editorProps.decorate).toBeTypeOf("function");
  });

  it("StrictMode 与会话初载不误关，Activity 隐藏与切换文档自动收起", async () => {
    const render = (mode: "visible" | "hidden", id: string) =>
      act(async () =>
        root.render(
          <StrictMode>
            <QueryClientProvider client={client}>
              <Activity mode={mode}>
                <Probe id={id} />
              </Activity>
            </QueryClientProvider>
          </StrictMode>
        )
      );

    await render("visible", "");
    await act(async () => current().open());
    expect(current().isOpen).toBe(true);

    // 会话 ID 从空串就绪为真实文档 ID 时保持打开
    await render("visible", "doc-1");
    await settle();
    expect(current().isOpen).toBe(true);
    expect(current().editorProps.decorate).toBeTypeOf("function");

    // 切页（Activity 隐藏）后自动收起，回来不再残留展开态和着色
    await render("hidden", "doc-1");
    await render("visible", "doc-1");
    expect(current().isOpen).toBe(false);
    expect(current().editorProps.decorate).toBeUndefined();

    // 切换正文 ID 同样收起历史面板
    await act(async () => current().open());
    await settle();
    expect(current().isOpen).toBe(true);
    await render("visible", "doc-2");
    await settle();
    expect(current().isOpen).toBe(false);
  });
});
