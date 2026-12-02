// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createNodeDocument,
  NodeTree,
  bytesToBase64,
  readNodeDocument,
  readDocumentIdentity,
  type HistoryResourceVersion,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { createHash } from "node:crypto";
import { localHistoryApi } from "./document-history";
import { commitLocalHistoryUpdate } from "../../../services/commit-local-history";
import type { collabLocalHistoryVersion } from "../../../services/tauri";
const io = vi.hoisted(() => ({ read: vi.fn(), resolve: vi.fn(), active: true }));
vi.mock("../../../services/tauri", () => ({
  collabLocalHistoryVersion: io.read,
  resolveLibraryResource: io.resolve,
}));
vi.mock("../../../services/content-write-context", () => ({
  captureContentWriteContext: async () => ({
    database: "library",
    generation: "generation",
    version: 0,
  }),
}));
afterEach(() => {
  vi.clearAllMocks();
  io.active = true;
});
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function fixture(legacy = true) {
  const image = await prepareContentContract("test.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    }),
    paragraph = await prepareContentContract("test.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
  const reference = `tau-resource:${"a".repeat(64)}`,
    doc = await createNodeDocument(
      { documentId: "document", baselineId: "baseline", epoch: 0 },
      {
        title: "history",
        bannerBg: "",
        bannerPosition: "center",
        content: [
          {
            type: "image",
            collabId: "image",
            tauContract: image.id,
            url: legacy ? "~/.editor/resources/old.png" : reference,
            children: [{ text: "" }],
          },
          {
            type: "paragraph",
            collabId: "paragraph",
            tauContract: paragraph.id,
            children: [{ text: "original text" }],
          },
        ],
      },
      { [image.id]: image.contract, [paragraph.id]: paragraph.contract },
      { allowLocalResources: true }
    ),
    tree = new NodeTree(doc);
  const baseline = Y.encodeStateAsUpdate(doc),
    vector = Y.encodeStateVector(doc);
  tree.setProperties("image", { url: reference }, "user");
  tree.insertText("paragraph", 0, "edited ", "user");
  const edit = Y.encodeStateAsUpdate(doc, vector),
    edited = Y.encodeStateAsUpdate(doc);
  tree.insertText("paragraph", 0, "later ", "user");
  const version = (sequence: number): Awaited<ReturnType<typeof collabLocalHistoryVersion>> => {
    const raw: HistoryResourceVersion = {
      id: '["document","base"]',
      document_id: "document",
      version_key: "base",
      previous_id: null,
      target_id: null,
      checkpoint: 1,
      metadata: '{"kind":"baseline"}',
      state: baseline,
      retired: 0,
    };
    const next = {
      ...raw,
      id: '["document","edit"]',
      version_key: "edit",
      previous_id: raw.id,
      checkpoint: 0,
      metadata: '{"kind":"edit","sealed":true}',
      state: edit,
    };
    const chain = sequence === 0 ? [raw] : [raw, next];
    return {
      entry: {
        sequence,
        operationId: sequence ? "edit" : "base",
        versionKey: sequence ? "edit" : "base",
        actorId: "local",
        actorName: "local",
        time: sequence + 1,
        kind: sequence ? "edit" : "baseline",
        sealed: true,
      },
      updates: sequence ? [baseline, edit].map(bytesToBase64) : [bytesToBase64(baseline)],
      previousSequence: sequence ? 0 : null,
      versionKey: sequence ? "edit" : "base",
      undone: false,
      resourceCandidate: {
        phase: "pending",
        ready: false,
        chain: chain.map(v => ({ ...v, state: v.state ? bytesToBase64(v.state) : null })),
      },
      resourceScope: {
        expectedDatabaseName: "library",
        expectedGeneration: "generation",
        contentId: 7,
        expectedCreatedAt: 1,
        expectedSourceId: "library",
        expectedDocumentId: "document",
      },
      resourceInventory: null,
    };
  };
  io.read.mockImplementation(async (_id, sequence) => version(sequence));
  return {
    doc,
    tree,
    reference,
    baseline,
    edited,
    version,
    dispose() {
      tree.dispose();
      doc.destroy();
    },
  };
}
const check = () => {
  if (!io.active) throw new Error("DATABASE_REPLACED");
};
it("移动历史旧路径不读取同名现文件，稳定附件迟到时文字可读且恢复撤销分开保护", async () => {
  const f = await fixture();
  try {
    const before = Y.encodeStateAsUpdate(f.doc),
      commit = vi.fn(),
      api = localHistoryApi(
        "cache",
        f.doc,
        check,
        async () => undefined,
        commit,
        () => undefined,
        check
      );
    io.resolve.mockRejectedValue(new Error("RESOURCE_PENDING"));
    const old = await api.preview(0);
    expect(old.canRestore).toBe(false);
    expect(old.value.content[0]?.url).toBe("");
    expect(old.unavailableResourceCount).toBe(1);
    expect(io.resolve).not.toHaveBeenCalled();
    const preview = await api.preview(1);
    expect(preview.canRestore).toBe(true);
    expect(preview.canUndo).toBe(false);
    expect(preview.pendingResourceCount).toBe(1);
    expect(preview.value.content[0]?.url).toBe(f.reference);
    expect(JSON.stringify(preview.value.content)).toContain("edited original text");
    await expect(api.apply({ kind: "undo", operationId: "undo", sequence: 1 })).rejects.toThrow(
      "HISTORY_RESOURCE_UNAVAILABLE"
    );
    expect(commit).not.toHaveBeenCalled();
    expect(hash(Y.encodeStateAsUpdate(f.doc))).toBe(hash(before));
    io.resolve.mockResolvedValue("/verified/immutable.bin");
    expect((await api.preview(1)).pendingResourceCount).toBe(0);
    expect(await api.resolveResource?.(f.reference)).toBe("/verified/immutable.bin");
    const wrong = f.version(1);
    wrong.resourceInventory = {
      payloadHash: "b".repeat(64),
      stateHash: "c".repeat(64),
      resources: [],
      unresolved: [],
    };
    io.read.mockImplementation(async (_id, sequence) =>
      sequence === 1 ? wrong : f.version(sequence)
    );
    await expect(api.preview(1)).rejects.toThrow("清单与回放不一致");
    io.active = false;
    await expect(api.resolveResource?.(f.reference)).rejects.toThrow("DATABASE_REPLACED");
  } finally {
    f.dispose();
  }
});
it("恢复在日志故障后保留原正文，丢确认使用同一增量重试并保留原基线", async () => {
  const f = await fixture(false);
  try {
    io.resolve.mockResolvedValue("/verified/file");
    let fail = true;
    const writes: string[] = [],
      identity = readDocumentIdentity(f.doc),
      before = Y.encodeStateAsUpdate(f.doc);
    const api = localHistoryApi(
        "cache",
        f.doc,
        check,
        async () => undefined,
        async update =>
          commitLocalHistoryUpdate(f.doc, update, {
            check,
            origin: "history",
            write: async raw => {
              writes.push(raw);
              if (fail) throw new Error("ack lost");
            },
          }),
        () => undefined,
        check
      ),
      preview = await api.preview(1);
    const action = {
      kind: "restore" as const,
      operationId: "restore-once",
      sequence: 1,
      expectedRevision: preview.headRevision,
    };
    await expect(api.apply(action)).rejects.toThrow("ack lost");
    expect(hash(Y.encodeStateAsUpdate(f.doc))).toBe(hash(before));
    await expect(api.apply({ ...action, operationId: "another-action" })).rejects.toThrow(
      "HISTORY_ACTION_PENDING"
    );
    fail = false;
    await api.apply(action);
    expect(writes.length).toBe(2);
    expect(writes[0]).toBe(writes[1]);
    expect(readDocumentIdentity(f.doc)).toEqual(identity);
    expect(readNodeDocument(f.doc).content).toEqual(readNodeDocumentFrom(f.edited).content);
  } finally {
    f.dispose();
  }
});

it("保留版本的预览按所选版本授权读取已退役前序，不能直接选择该前序", async () => {
  const f = await fixture(false);
  try {
    io.resolve.mockResolvedValue("/verified/file");
    io.read.mockImplementation(async (_id, sequence, dependencyOf) => {
      if (sequence === 0 && dependencyOf !== 1) throw new Error("retired history");
      return f.version(sequence);
    });
    const before = Y.encodeStateAsUpdate(f.doc);
    const api = localHistoryApi(
      "cache",
      f.doc,
      check,
      async () => undefined,
      async () => undefined,
      () => undefined,
      check
    );
    const shown = await api.preview(1);
    expect(JSON.stringify(shown.value.content)).toContain("edited original text");
    expect(shown.canUndo).toBe(true);
    await expect(api.preview(0)).rejects.toThrow("retired history");
    expect(hash(Y.encodeStateAsUpdate(f.doc))).toBe(hash(before));
  } finally {
    f.dispose();
  }
});
it("原生日志等待期间的独立输入与恢复增量共同保留，旧资源作用域结束后停止采用", async () => {
  const f = await fixture(false);
  try {
    io.resolve.mockResolvedValue("/verified/file");
    const api = localHistoryApi(
        "cache",
        f.doc,
        check,
        async () => undefined,
        async update =>
          commitLocalHistoryUpdate(f.doc, update, {
            check,
            origin: "history",
            write: async () => {
              f.tree.insertText("paragraph", 0, "concurrent ", "user");
            },
          }),
        () => undefined,
        check
      ),
      preview = await api.preview(1);
    await api.apply({
      kind: "restore",
      sequence: 1,
      operationId: "restore-with-input",
      expectedRevision: preview.headRevision,
    });
    expect(JSON.stringify(readNodeDocument(f.doc).content)).toContain("concurrent ");
    expect(JSON.stringify(readNodeDocument(f.doc).content)).toContain("edited original text");
    const state = Y.encodeStateAsUpdate(f.doc),
      candidate = new Y.Doc({ gc: false });
    Y.applyUpdate(candidate, state);
    const tree = new NodeTree(candidate);
    tree.insertText("paragraph", 0, "rejected ", "history");
    const delta = Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(f.doc));
    tree.dispose();
    candidate.destroy();
    await expect(
      commitLocalHistoryUpdate(f.doc, delta, {
        check,
        origin: "history",
        write: async () => {
          io.active = false;
        },
      })
    ).rejects.toThrow("DATABASE_REPLACED");
    expect(hash(Y.encodeStateAsUpdate(f.doc))).toBe(hash(state));
  } finally {
    f.dispose();
  }
});
function readNodeDocumentFrom(state: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, state);
    return readNodeDocument(doc);
  } finally {
    doc.destroy();
  }
}
