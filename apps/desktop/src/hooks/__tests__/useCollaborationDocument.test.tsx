import { act, Activity, createRef, memo } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { Node } from "slate";
import { Editor, createEditorKit, type EditorRef } from "@tau/editor";
import { IResourceService } from "@tau/shared/host-services";
import * as Y from "yjs";
import { createNodeDocument } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";

const host = vi.hoisted(() => ({
  listeners: new Map<string, (event: unknown, payload: unknown) => void>(),
  update: vi.fn(),
  ack: vi.fn(),
  unsubscribe: vi.fn(),
  preserveDocument: vi.fn(),
  upload: vi.fn(),
  prepareResource: vi.fn(),
  snapshot: undefined as undefined | Record<string, unknown>,
}));
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<typeof import("@/electron")>()),
  on: (channel: string, listener: (event: unknown, payload: unknown) => void) =>
    host.listeners.set(channel, listener),
  off: (channel: string) => host.listeners.delete(channel),
}));
vi.mock("@/hooks/useUploadResource", () => ({ uploadResource: host.upload }));
vi.mock("@/commands/contracts/collaboration", () => {
  const commands = {
    freezeAck: { call: host.ack },
    resolveResource: { call: vi.fn() },
    awareness: { call: vi.fn(async () => {}) },
    inputDraft: { call: vi.fn(async () => {}) },
    documentDraft: { call: host.preserveDocument },
    subscribe: { call: vi.fn(async () => host.snapshot) },
    unsubscribe: { call: host.unsubscribe },
    update: { call: host.update },
    prepareFragment: { call: vi.fn() },
    prepareResource: { call: host.prepareResource },
    updateNodeView: { call: vi.fn() },
  };
  return { collaborationCommands: commands, localContentCommands: commands };
});

import useCollaborationDocument from "../useCollaborationDocument";
import { useBoundContentDocument } from "../useContentDocument";

afterEach(() => {
  vi.useRealTimers();
  host.listeners.clear();
  for (const fn of [
    host.update,
    host.ack,
    host.unsubscribe,
    host.preserveDocument,
    host.upload,
    host.prepareResource,
  ])
    fn.mockReset();
});

it.each(["local", "shared"] as const)(
  "正文视图停驻时保留文档，恢复后继续同步，换源和卸载才释放（%s）",
  async mode => {
    // 白板卡片随侧栏切换停驻后，旧编辑器曾在新订阅就绪前重连已销毁的节点树。
    const documentIdentity = { documentId: "activity", baselineId: "activity", epoch: 0 };
    const paragraph = await prepareContentContract("tau.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
    const source = await createNodeDocument(
      documentIdentity,
      {
        title: "",
        content: [{ type: "paragraph", tauContract: paragraph.id, children: [{ text: "原文" }] }],
        bannerBg: "",
        bannerPosition: "center",
      },
      { [paragraph.id]: paragraph.contract }
    );
    host.snapshot = {
      documentIdentity,
      state: Y.encodeStateAsUpdate(source),
      session: { mode, role: mode === "local" ? "owner" : "editor", frozen: false },
      user: {},
    };
    host.update.mockImplementation(async (_id, update) => Y.applyUpdate(source, update));
    host.unsubscribe.mockResolvedValue(undefined);
    const kit = createEditorKit({
      services: [register => register(IResourceService, { upload: async () => "" })],
    });
    const ref = createRef<EditorRef>();
    let current: ReturnType<typeof useCollaborationDocument> | undefined;
    const Harness = memo(function Harness() {
      current = useCollaborationDocument("activity", mode);
      const bound = useBoundContentDocument(current.binding, { kit, readonly: true });
      return bound.document ? (
        <Editor ref={ref} kit={kit} document={bound.document} readonly />
      ) : null;
    });
    const container = document.createElement("div"),
      root = createRoot(container);
    document.body.appendChild(container);
    const render = (hidden = false) =>
      act(async () =>
        root.render(
          <DndProvider backend={HTML5Backend}>
            <Activity mode={hidden ? "hidden" : "visible"}>
              <Harness />
            </Activity>
          </DndProvider>
        )
      );
    const ready = (text: string) =>
      vi.waitFor(async () => {
        await act(async () => Promise.resolve());
        expect(current?.error).toBeUndefined();
        const editor = ref.current?.getEditor();
        if (!editor) throw new Error("正文编辑器尚未就绪");
        expect(Node.string(editor)).toBe(text);
      });
    const currentDocument = () => {
      const doc = current?.binding?.doc;
      if (!doc) throw new Error("正文尚未连接");
      return doc;
    };
    try {
      await render();
      await ready("原文");
      for (let round = 0; round < 2; round++) {
        const previous = currentDocument();
        await render(true);
        expect(previous.isDestroyed).toBe(false);
        expect(host.unsubscribe).not.toHaveBeenCalled();
        await render();
        await ready("原文");
        expect(currentDocument()).toBe(previous);
        await act(async () => currentDocument().getText("title").insert(0, "新"));
        expect(source.getText("title").toString()).toBe("新".repeat(round + 1));
        host.snapshot = { ...host.snapshot, state: Y.encodeStateAsUpdate(source) };
      }
      const previous = currentDocument();
      await act(async () => current?.retry());
      await ready("原文");
      expect(currentDocument()).not.toBe(previous);
      expect(previous.isDestroyed).toBe(true);
      expect(currentDocument().getText("title").toString()).toBe("新新");
    } finally {
      const active = current?.binding?.doc;
      await act(async () => root.unmount());
      source.destroy();
      container.remove();
      if (active) expect(active.isDestroyed).toBe(true);
    }
  }
);

it("合并预览快照期间，连续编辑仍立即送达主进程并最终呈现最新正文", async () => {
  const identity = { documentId: "preview", baselineId: "preview", epoch: 0 };
  const paragraph = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const source = await createNodeDocument(
    identity,
    {
      title: "",
      content: [{ type: "paragraph", tauContract: paragraph.id, children: [{ text: "原文" }] }],
      bannerBg: "",
      bannerPosition: "center",
    },
    { [paragraph.id]: paragraph.contract }
  );
  host.snapshot = {
    documentIdentity: identity,
    state: Y.encodeStateAsUpdate(source),
    session: { mode: "local", role: "owner", frozen: false },
    user: {},
  };
  host.update.mockImplementation(async (_id, update) => Y.applyUpdate(source, update));
  host.unsubscribe.mockResolvedValue(undefined);
  let current: ReturnType<typeof useCollaborationDocument> | undefined;
  function Harness() {
    current = useCollaborationDocument("preview", "local");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));
  await vi.waitFor(() => expect(current?.binding).toBeDefined());
  vi.useFakeTimers();
  try {
    const doc = current?.binding?.doc;
    if (!doc) throw new Error("正文尚未连接");
    await act(async () => {
      for (const character of "abcde")
        doc.getText("title").insert(doc.getText("title").length, character);
    });
    expect(source.getText("title").toString()).toBe("abcde");
    expect(current?.article?.title).toBe("");
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(current?.article?.title).toBe("abcde");
  } finally {
    await act(async () => root.unmount());
    source.destroy();
  }
});

it.each(["local", "shared"] as const)(
  "编辑未送达主进程时不回执冻结、不注销视图，送达后才放行（%s）",
  async mode => {
    const documentIdentity = {
      documentId: mode === "local" ? "stable-document" : "doc",
      baselineId: "base",
      epoch: mode === "local" ? 3 : 0,
    };
    const paragraph = await prepareContentContract("tau.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
    const image = await prepareContentContract("tau.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    });
    const source = await createNodeDocument(
      documentIdentity,
      {
        title: "",
        content: [
          {
            type: "paragraph",
            collabId: "p",
            tauContract: paragraph.id,
            children: [{ text: "原文" }],
          },
          {
            type: "image",
            collabId: "image",
            tauContract: image.id,
            url:
              mode === "local"
                ? "~/.editor/resources/image.webp"
                : "https://images.test/image.webp",
            children: [{ text: "" }],
          },
        ],
        bannerBg: "",
        bannerPosition: "center",
      },
      { [paragraph.id]: paragraph.contract, [image.id]: image.contract },
      { allowLocalResources: true }
    );
    host.snapshot = {
      documentIdentity,
      state: Y.encodeStateAsUpdate(source),
      session: { mode, role: mode === "local" ? "owner" : "editor", frozen: false },
      user: {},
    };
    source.destroy();
    host.update.mockRejectedValue(new Error("编辑视图已失效"));
    host.preserveDocument.mockResolvedValue(undefined);
    host.ack.mockResolvedValue(undefined);
    host.unsubscribe.mockResolvedValue(undefined);

    let current: ReturnType<typeof useCollaborationDocument>;
    function Harness() {
      current = useCollaborationDocument("doc", mode);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Harness />));
    await vi.waitFor(() => expect(current!.binding).toBeDefined());
    expect(current!.error).toBeUndefined();
    expect(current!.article!.content[0].children).toMatchObject([{ text: "原文" }]);
    expect(current!.binding!.doc.getMap("meta").get("documentId")).toBe(
      documentIdentity.documentId
    );
    const uploaded = "https://images.test/compressed.webp";
    host.upload.mockResolvedValue(uploaded);
    host.prepareResource.mockResolvedValue(uploaded);
    const bytes = new Uint8Array([1, 2, 3]);
    const file = Object.assign(new File([bytes], "image.png", { type: "image/png" }), {
      arrayBuffer: async () => bytes.buffer,
    });
    await expect(current!.binding!.uploadResource(file)).resolves.toBe(uploaded);
    expect(host.upload).toHaveBeenCalledWith(file);
    expect(host.prepareResource).toHaveBeenCalledWith(current!.binding!.viewId, uploaded);

    await act(async () => current!.binding!.doc.getText("title").insert(0, "未送达"));
    await vi.waitFor(() => expect(host.preserveDocument).toHaveBeenCalled());
    expect(current!.error).toBe("编辑视图已失效");

    await act(async () =>
      host.listeners.get("collaboration:freeze")!(undefined, {
        documentId: "doc",
        frozen: true,
        requestId: "freeze-1",
      })
    );
    await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
    expect(host.ack).not.toHaveBeenCalled();

    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearInterval"] });
    await act(async () => root.unmount());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(host.unsubscribe).not.toHaveBeenCalled();

    host.update.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(host.update).toHaveBeenLastCalledWith("doc", expect.any(Uint8Array), expect.any(String));
    expect(host.unsubscribe).toHaveBeenCalledTimes(1);
  }
);
