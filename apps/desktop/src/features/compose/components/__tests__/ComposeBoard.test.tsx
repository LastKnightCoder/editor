import { Activity, act, useImperativeHandle, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import * as Y from "yjs";
import { WhiteboardModel } from "@tau/collaboration";
import type { ContentEntityReference } from "@tau/db-schema/content-identities";
import {
  createWhiteboardBinding,
  prepareBuiltinWhiteboardTypes,
} from "@tau/whiteboard/collaboration";
import { createDocumentExtension, createFrameExtension } from "@tau/whiteboard/extensions";
import { Whiteboard } from "@tau/whiteboard";
import type { BoardCanvas } from "@/features/whiteboards/components/BoardCanvas";
import useSettingStore from "@/stores/useSettingStore";
import { composeBoardTranslator } from "../../board.i18n";
import { ComposeSessionContext, createComposeSession } from "../../session";
import { ComposeBoard } from "../ComposeBoard";

const io = vi.hoisted(() => ({
  reference: vi.fn(),
  insight: vi.fn(),
  canvas: vi.fn(),
  flush: vi.fn(),
  gather: vi.fn(),
}));
vi.mock("@/commands/whiteboard-document", () => ({ referenceWhiteboardEntity: io.reference }));
vi.mock("@/commands/insight-actions", () => ({ insightAction: io.insight }));
vi.mock("@/features/whiteboards/components/BoardCanvas", () => ({
  BoardCanvas: (props: ComponentProps<typeof BoardCanvas>) => {
    useImperativeHandle(props.ref, () => ({ flush: io.flush }), []);
    return io.canvas(props);
  },
}));
vi.mock("../IntentCard", () => ({ IntentCard: () => null, IntentButton: () => null }));
vi.mock("@/stores/useSettingStore", async () => {
  const { create } = await import("zustand");
  return { default: create(() => ({ setting: { database: { active: "A" } } })) };
});
vi.mock("../../queries", () => {
  const board = {
    pageId: 1,
    intent: "",
    contentId: 1,
    dismissed: [],
    createTime: 1,
    updateTime: 1,
  };
  return {
    useComposeBoard: () => ({ board, loading: false, dismiss: { mutate: vi.fn() } }),
    useGather: () => ({ mutateAsync: io.gather }),
    useGatherEnabled: () => true,
    useGatherPhase: () => null,
    cancelGather: vi.fn(),
  };
});

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function setup(seed = false) {
  io.flush.mockResolvedValue(undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "A" } },
  }));
  const doc = new Y.Doc({ gc: false });
  const model = new WhiteboardModel(doc);
  const builtins = await prepareBuiltinWhiteboardTypes();
  const pageId = model.submit([{ type: "create_page", title: "素材" }], null).createdIds[0];
  const binding = createWhiteboardBinding(model, {
    pageId,
    types: builtins.types,
    preparedContracts: builtins.prepared,
  });
  let extensions: ComponentProps<typeof Whiteboard>["extensions"] | undefined;
  io.canvas.mockImplementation((props: ComponentProps<typeof BoardCanvas>) => {
    extensions ??= [
      createDocumentExtension({}),
      createFrameExtension(),
      ...(props.extensions ?? []),
    ];
    return (
      <Whiteboard
        document={binding}
        initData={[]}
        extensions={extensions}
        showSidebar={false}
        showToolbar={false}
        showAttributeSetter={false}
        showStatusBar={false}
      />
    );
  });
  const session = createComposeSession(() => null);
  const target: ContentEntityReference = { sourceId: "library", kind: "card", entityId: "note" };
  let finish: (target: ContentEntityReference) => void = () => {
    throw new Error("引用请求未就绪");
  };
  const waiting = new Promise<ContentEntityReference>(resolve => {
    finish = resolve;
  });
  io.reference.mockReturnValue(waiting);
  io.insight.mockImplementation(async (kind: string) =>
    kind === "composition" && seed
      ? {
          ref: { kind: "article", id: 1 },
          contentId: 1,
          seedId: "insight-seed",
          seedPending: true,
          pending: true,
          groups: [
            {
              name: "素材",
              items: [
                {
                  ref: { kind: "card", id: 7 },
                  contentId: 8,
                  title: "资料",
                  heading: "",
                  block: 0,
                  why: "",
                },
              ],
            },
          ],
        }
      : null
  );
  io.gather.mockResolvedValue({
    groups: [
      {
        name: "素材组",
        items: [
          {
            ref: { kind: "card", id: 7 },
            contentId: 8,
            title: "资料",
            why: "",
            heading: "",
            block: 0,
          },
        ],
      },
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(() => {
    model.dispose();
    doc.destroy();
    host.remove();
  });
  cleanups.push(async () => {
    await act(async () => root.unmount());
  });
  const render = (mode: "visible" | "hidden") =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <Activity mode={mode}>
          <ComposeSessionContext.Provider value={session}>
            <ComposeBoard contentId={1} hostRef={{ kind: "article", id: 1 }} initialIntent="" />
          </ComposeSessionContext.Provider>
        </Activity>
      </DndProvider>
    );
  await act(async () => render("visible"));
  const gatherButton = [...host.querySelectorAll("button")].find(
    button => button.title === composeBoardTranslator.t("board.moreHint")
  );
  if (!seed) {
    if (!gatherButton) throw new Error("召集入口未就绪");
    await act(async () => gatherButton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  }
  const api = session.getState().board;
  if (!api) throw new Error("白板 API 未就绪");
  return {
    model,
    render,
    session,
    api,
    target,
    finish: () => finish(target),
    documents: () => model.read().pages[0].children.flatMap(frame => frame.children),
  };
}

it("解析引用时无关投影变化不丢弃待放入素材", async () => {
  const f = await setup();
  await act(async () => {
    f.model.submit([{ type: "edit_title", edit: { offset: 0, remove: 0, text: "新标题" } }], null);
    f.finish();
  });
  expect(f.documents().map(node => node.entity)).toEqual([f.target]);
});

it("解析完成时画布失活则等待，恢复后原批次只提交一次", async () => {
  const f = await setup();
  await act(async () => f.render("hidden"));
  await act(async () => {
    f.finish();
  });
  expect(f.documents()).toEqual([]);
  await act(async () => {
    f.render("visible");
  });
  expect(f.documents().map(node => node.entity)).toEqual([f.target]);
  await act(async () => f.session.setState({ documents: [] }));
  expect(f.documents().map(node => node.entity)).toEqual([f.target]);
});

it("引用解析期间切库，迟到结果不写回原画布", async () => {
  const f = await setup();
  await act(async () => {
    useSettingStore.setState(state => ({
      setting: { ...state.setting, database: { ...state.setting.database, active: "B" } },
    }));
    f.finish();
  });
  expect(f.documents()).toEqual([]);
});

it("洞见素材落盘确认后才确认消费，恢复页面不会重复摆放", async () => {
  const f = await setup(true);
  const barrier = Promise.withResolvers<void>();
  io.flush.mockReturnValueOnce(barrier.promise);
  expect(io.insight.mock.calls.some(([kind]) => kind === "seedApplied")).toBe(false);
  await act(async () => {
    f.finish();
  });
  expect(f.documents().map(node => node.entity)).toEqual([f.target]);
  expect(io.insight.mock.calls.some(([kind]) => kind === "seedApplied")).toBe(false);
  await act(async () => barrier.resolve());
  expect(io.insight.mock.calls.some(([kind]) => kind === "seedApplied")).toBe(true);
  await act(async () => f.render("hidden"));
  await act(async () => f.render("visible"));
  expect(f.documents().map(node => node.entity)).toEqual([f.target]);
});
