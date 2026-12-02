import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Descendant } from "slate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  NodeTree,
  base64ToBytes,
  bytesToBase64,
  createNodeDocument,
  type ContentNode,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { IResourceService, type ResourceService } from "@tau/shared/host-services";
import type { ContentDetailResponse } from "../../types";
import useLocalContentDocument, { type LocalContentDocument } from "../useLocalContentDocument";
import { localContentNative } from "../../services/__tests__/content-state-native";
const native = localContentNative();

const io = vi.hoisted(() => ({
  read: vi.fn(),
  discard: vi.fn(),
  write: vi.fn(),
  draft: vi.fn(),
  prepareResource: vi.fn(async () => `tau-resource:${"a".repeat(64)}`),
  resolveResource: vi.fn(async () => "~/.editor/resources/image.png"),
  historyVersion: vi.fn(),
  tree: null as NodeTree | null,
  resources: { upload: vi.fn(), remoteResourceToLocal: vi.fn() },
}));
vi.mock("../../services/tauri", () => ({
  readContentState: (detail: ContentDetailResponse) => native.read(detail),
  getContentDetail: (id: number) => native.load(id),
  updateContent: (...args: Parameters<typeof native.save>) => native.save(...args),
  collabReadCache: io.read,
  collabDiscardCache: io.discard,
  collabWriteCache: io.write,
  collabInputDraft: io.draft,
  prepareLibraryResource: io.prepareResource,
  resolveLibraryResource: io.resolveResource,
  collabLocalHistoryVersion: io.historyVersion,
  collabNodeViews: async () => ({}),
}));
vi.mock("../../services/editorKit", () => ({
  getMobileContentKit: () => ({ extensions: [], registry: { get: () => io.resources } }),
}));
vi.mock("../../app/plugins/content", () => ({
  mobileContentPlugins: {
    subscribe: () => () => {},
    getRevision: () => 0,
    prepareEditorContracts: async () => ({ additionalContracts: () => ({}) }),
  },
}));
vi.mock("@tau/editor-collab", () => ({
  createNodeTreeDocument: (tree: NodeTree) => {
    io.tree = tree;
    return {};
  },
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
vi.mock("../../components/toast", () => ({ toast }));
beforeEach(() => native.reset());
afterEach(() => {
  vi.clearAllMocks();
  io.tree = null;
});

it("本机正文保存失败后冲刷重试完整因果链，重开能恢复失败期间的输入", async () => {
  const contract = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const content: Descendant[] = [
    {
      type: "paragraph",
      collabId: "p",
      tauContract: contract.id,
      children: [{ type: "formatted", text: "原文" }],
    } as Descendant,
  ];
  const metadata = {
    contentId: 7,
    documentTitle: "已有持久标题",
    createTime: 1,
    updateTime: 1,
    content,
    count: 2,
    card: null,
    librarySourceId: "library",
    documentId: "body",
    revision: "revision",
    contracts: { [contract.id]: contract.contract },
  } as ContentDetailResponse;
  let document: LocalContentDocument | undefined;
  const options = { contentId: 7, content, metadata, version: 1, onChange: vi.fn() };
  function Harness() {
    document = useLocalContentDocument(options);
    return null;
  }
  io.write.mockResolvedValue("saved");
  const container = window.document.createElement("div"),
    root = createRoot(container);
  window.document.body.append(container);
  try {
    await act(async () => {
      root.render(<Harness />);
    });
    await vi.waitFor(() => expect(io.tree).not.toBeNull());
    let resources: ResourceService | undefined;
    document!.services!((id, service) => {
      if (id === IResourceService) resources = service as ResourceService;
    });
    const imagePath = "~/.editor/resources/image.png";
    io.resources.upload.mockResolvedValue(imagePath);
    const reference = await resources?.upload(new File(["image"], "image.png"));
    if (!reference) throw new Error("附件上传没有返回资源引用");
    expect(reference).toBe(`tau-resource:${"a".repeat(64)}`);
    expect(await resources?.remoteResourceToLocal?.(reference)).toBe(imagePath);
    expect(await document!.prepareResource("~/.editor/resources/recording.m4a")).toBe(
      `tau-resource:${"a".repeat(64)}`
    );
    expect(await resources!.remoteResourceToLocal!(imagePath)).toBe(imagePath);
    expect(io.resources.remoteResourceToLocal).not.toHaveBeenCalled();
    const seed = io.write.mock.calls[0][0].state;
    const tree = io.tree!;
    expect(tree.doc.getText("title").toString()).toBe(metadata.documentTitle);
    const saved: string[] = [];
    const attempts = io.write.mock.calls.length;
    io.write.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => {
      tree.insertText("p", 2, "甲", {});
    });
    await vi.waitFor(() => expect(io.write.mock.calls.length).toBeGreaterThan(attempts));
    io.write.mockImplementation(async payload => {
      saved.push(payload.state);
      return "saved";
    });
    await act(async () => {
      tree.insertText("p", 3, "乙", {});
      await document!.flush();
    });
    const restored = new Y.Doc();
    Y.applyUpdate(restored, base64ToBytes(seed));
    saved.filter(Boolean).forEach(update => Y.applyUpdate(restored, base64ToBytes(update)));
    const read = new NodeTree(restored);
    expect(restored.store.pendingStructs).toBeNull();
    expect(JSON.stringify(read.read())).toContain("原文甲乙");
    read.dispose();
    restored.destroy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

async function paragraph(text: string) {
  const contract = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const content: Descendant[] = [
    {
      type: "paragraph",
      collabId: "p",
      tauContract: contract.id,
      children: [{ type: "formatted", text }],
    } as Descendant,
  ];
  return { contract, content };
}

it.each([
  ["无未保存改动", false],
  ["有未保存改动", true],
])("主库被其他入口更新后打开：%s时备份缓存并按主库重建，不暂停写入", async (_, pending) => {
  const { contract, content: stale } = await paragraph("手机上的旧内容");
  const { content: latest } = await paragraph("桌面同步过来的新内容");
  const contracts = { [contract.id]: contract.contract };
  const cachedDoc = await createNodeDocument(
    { documentId: "body", baselineId: "cache-base", epoch: 0 },
    { title: "", bannerBg: "", bannerPosition: "center", content: stale as ContentNode[] },
    contracts
  );
  io.read.mockResolvedValue({
    metadata: {
      id: "local:library:body",
      mode: "local",
      baselineId: "cache-base",
      epoch: 0,
      pending,
      source: {
        librarySourceId: "library",
        contentDocumentId: "body",
        projectionRevision: "old-revision",
        contentId: 7,
        contentCreatedAt: 1,
      },
    },
    state: bytesToBase64(Y.encodeStateAsUpdate(cachedDoc)),
    updates: [],
    revision: "cache",
    inputDrafts: [],
  });
  cachedDoc.destroy();
  io.write.mockResolvedValue("saved");
  const metadata = {
    contentId: 7,
    createTime: 1,
    updateTime: 2,
    content: latest,
    count: 6,
    card: null,
    librarySourceId: "library",
    documentId: "body",
    revision: "new-revision",
    contracts,
  } as ContentDetailResponse;
  const onChange = vi.fn();
  function Harness() {
    useLocalContentDocument({ contentId: 7, content: latest, metadata, version: 1, onChange });
    return null;
  }
  const container = window.document.createElement("div"),
    root = createRoot(container);
  window.document.body.append(container);
  try {
    await act(async () => {
      root.render(<Harness />);
    });
    await vi.waitFor(() => expect(io.tree).not.toBeNull());
    expect(io.discard).toHaveBeenCalledWith("local:library:body", "主库快照已变化，旧日志另行保全");
    expect(JSON.stringify(io.tree!.read())).toContain("桌面同步过来的新内容");
    expect(io.write.mock.calls[0][0].metadata.source.projectionRevision).toBe("new-revision");
    expect(io.write.mock.calls[0][0].expectedRevision).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
    // 缓存重建保持静默，不弹提示
    expect(toast.info).not.toHaveBeenCalled();
    for (const [value] of onChange.mock.calls)
      expect(JSON.stringify(value)).not.toContain("手机上的旧内容");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("等候存储要求补写快照时，固定版本不包含下一笔输入", async () => {
  const { contract, content } = await paragraph("甲");
  const metadata = {
    contentId: 7,
    createTime: 1,
    content,
    count: 1,
    librarySourceId: "library",
    documentId: "body",
    revision: "v",
    contracts: { [contract.id]: contract.contract },
  } as ContentDetailResponse;
  const root = createRoot(window.document.createElement("div"));
  let model: LocalContentDocument | undefined;
  function Harness() {
    model = useLocalContentDocument({
      contentId: 7,
      content,
      metadata,
      version: 1,
      onChange: vi.fn(),
    });
    return null;
  }
  io.read.mockResolvedValue(null);
  io.write.mockResolvedValue("saved");
  const persisted: string[] = [];
  let fixed: string | undefined;
  let rejectWrite: ((reason: Error) => void) | undefined;
  try {
    await act(async () => {
      root.render(<Harness />);
    });
    await vi.waitFor(() => expect(io.tree).not.toBeNull());
    const tree = io.tree;
    if (!tree || !model) throw new Error("正文尚未打开");
    io.write
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectWrite = reject;
          })
      )
      .mockImplementation(async payload => {
        if (payload.history?.checkpoint) fixed = payload.history.checkpoint;
        if (payload.state) persisted.push(payload.state);
        return "saved";
      });
    await act(async () => {
      tree.insertText("p", 1, "乙", null);
    });
    await vi.waitFor(() => expect(typeof rejectWrite).toBe("function"));
    await act(async () => {
      tree.insertText("p", 2, "丙", null);
      rejectWrite?.(new Error("HISTORY_CHECKPOINT_REQUIRED"));
      await model?.flush();
    });
    if (!fixed) throw new Error("未收到固定检查点");
    const snapshot = new Y.Doc({ gc: false });
    const view = new NodeTree(snapshot);
    try {
      Y.applyUpdate(snapshot, base64ToBytes(fixed));
      expect(view.read()[0].children?.[0].text).toBe("甲乙");
      for (const update of persisted) Y.applyUpdate(snapshot, base64ToBytes(update));
      expect(view.read()[0].children?.[0].text).toBe("甲乙丙");
    } finally {
      view.dispose();
      snapshot.destroy();
    }
  } finally {
    await act(async () => root.unmount());
  }
});
it("真实正文hook的历史恢复在原生日志拒绝时不改内存，准确重试只写一份历史", async () => {
  const contract = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const content: Descendant[] = [
    {
      type: "paragraph",
      collabId: "p",
      tauContract: contract.id,
      children: [{ type: "formatted", text: "原始正文" }],
    } as Descendant,
  ];
  const metadata = {
    contentId: 7,
    documentTitle: "title",
    createTime: 1,
    updateTime: 1,
    content,
    count: 4,
    card: null,
    librarySourceId: "library",
    documentId: "body",
    revision: "revision",
    contracts: { [contract.id]: contract.contract },
  } as ContentDetailResponse;
  let model: LocalContentDocument | undefined;
  function Harness() {
    model = useLocalContentDocument({
      contentId: 7,
      content,
      metadata,
      version: 1,
      onChange: () => undefined,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  io.read.mockResolvedValue(null);
  io.write.mockResolvedValue("saved");
  try {
    await act(async () => root.render(<Harness />));
    await vi.waitFor(() => expect(io.tree).not.toBeNull());
    const tree = io.tree,
      api = model?.editHistory;
    if (!tree || !api) throw new Error("正文历史尚未就绪");
    const baseline = Y.encodeStateAsUpdate(tree.doc),
      version = {
        id: '["body","base"]',
        document_id: "body",
        version_key: "base",
        previous_id: null,
        target_id: null,
        checkpoint: 1,
        metadata: '{"kind":"baseline"}',
        state: bytesToBase64(baseline),
        retired: 0,
      };
    io.historyVersion.mockResolvedValue({
      entry: {
        sequence: 0,
        versionKey: "base",
        operationId: "base",
        kind: "baseline",
        actorId: "local",
        actorName: "local",
        time: 1,
      },
      updates: [bytesToBase64(baseline)],
      previousSequence: null,
      versionKey: "base",
      undone: false,
      resourceScope: {
        expectedDatabaseName: "",
        expectedGeneration: "",
        expectedSourceId: "library",
        expectedDocumentId: "body",
        contentId: 7,
        expectedCreatedAt: 1,
      },
      resourceCandidate: { phase: "pending", ready: false, chain: [version] },
      resourceInventory: null,
    });
    await act(async () => {
      tree.insertText("p", 0, "后来输入", null);
      await model?.flush();
    });
    const current = Y.encodeStateAsUpdate(tree.doc),
      preview = await api.preview(0),
      action = {
        kind: "restore" as const,
        operationId: "restore-once",
        sequence: 0,
        expectedRevision: preview.headRevision,
      };
    let reject = true;
    const originalWrites: string[] = [];
    io.write.mockImplementation(async payload => {
      if (payload.history?.kind === "restore") {
        originalWrites.push(payload.state);
        if (reject) throw new Error("native historical write fault");
      }
      return "saved";
    });
    await act(async () => {
      await expect(api.apply(action)).rejects.toThrow("native historical write fault");
    });
    expect(bytesToBase64(Y.encodeStateAsUpdate(tree.doc))).toBe(bytesToBase64(current));
    reject = false;
    await act(async () => api.apply(action));
    expect(originalWrites.length).toBe(2);
    expect(originalWrites[0]).toBe(originalWrites[1]);
    expect(tree.read()[0]?.children?.[0]?.text).toBe("原始正文");
    const versions = io.write.mock.calls
      .map(call => call[0].history)
      .filter(value => value?.kind === "restore");
    expect(versions.every(value => value.resourceProofs.length === 1)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});
