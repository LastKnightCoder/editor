// @vitest-environment node
import { expect, it } from "vitest";
import * as Y from "yjs";
import { createHash } from "node:crypto";
import { createNodeDocument, NodeTree, bytesToBase64 } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import {
  calculateHistoryResourceCandidate,
  prepareHistoryResources,
  type HistoryResourceCandidate,
} from "../content-history-resources";
import { prepareContentHistoryWithAccess } from "../content-history-preparation";

const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
async function sample() {
  const image = await prepareContentContract("test.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    }),
    stable = "a".repeat(64),
    legacy = "~/.editor/resources/旧图😀.png";
  const doc = await createNodeDocument(
    { documentId: "doc", baselineId: "baseline", epoch: 0 },
    {
      title: "title",
      bannerBg: "#fff",
      bannerPosition: "center",
      content: [
        {
          type: "image",
          collabId: "stable",
          tauContract: image.id,
          url: `tau-resource:${stable}`,
          ordinary: legacy,
          children: [{ text: "" }],
        },
        {
          type: "image",
          collabId: "old",
          tauContract: image.id,
          url: legacy,
          children: [{ text: "" }],
        },
      ],
    },
    { [image.id]: image.contract },
    { allowLocalResources: true }
  );
  const tree = new NodeTree(doc),
    state = Y.encodeStateAsUpdate(doc);
  tree.removeNode("stable", "user");
  const after = Y.encodeStateAsUpdate(doc),
    delta = Y.encodeStateAsUpdate(doc, Y.encodeStateVectorFromUpdate(state));
  const baseline = {
    id: '["doc","基线😀"]',
    document_id: "doc",
    version_key: "基线😀",
    previous_id: null,
    target_id: null,
    checkpoint: 1,
    metadata: '{"kind":"baseline"}',
    retired: 0,
    state: bytesToBase64(state),
  };
  const edited = {
    ...baseline,
    id: '["doc","edit"]',
    version_key: "edit",
    previous_id: baseline.id,
    checkpoint: 0,
    metadata: '{"kind":"edit","sealed":true}',
    state: bytesToBase64(delta),
  };
  tree.dispose();
  doc.destroy();
  return {
    candidate: {
      phase: "pending",
      ready: false,
      chain: [baseline, edited],
    } satisfies HistoryResourceCandidate,
    stable,
    legacy,
    state,
    after,
  };
}

it("浏览器历史回放包含删除节点的资源，旧路径仅记录摘要并保持归档原字节", async () => {
  const f = await sample(),
    before = JSON.stringify(f.candidate),
    result = await calculateHistoryResourceCandidate(f.candidate, () => undefined);
  expect(result.value.resources).toEqual([f.stable]);
  expect(result.value.unresolved).toEqual([digest(f.legacy)]);
  expect(result.value.stateHash).toBe(digest(f.after));
  const target = f.candidate.chain.at(-1);
  if (!target) throw new Error("fixture missing");
  const header = JSON.stringify([
    target.id,
    target.document_id,
    target.version_key,
    target.previous_id,
    target.target_id,
    0,
    target.metadata,
    0,
  ]);
  const original = Buffer.concat([Buffer.from(header), Buffer.from(target.state, "base64")]);
  expect(result.value.payloadHash).toBe(digest(original));
  expect(JSON.stringify(f.candidate)).toBe(before);
  const broken = structuredClone(f.candidate);
  const brokenEdit = broken.chain[1];
  if (!brokenEdit) throw new Error("fixture edit missing");
  brokenEdit.document_id = "other";
  await expect(calculateHistoryResourceCandidate(broken, () => undefined)).rejects.toThrow(
    "身份链"
  );
  const cycle = structuredClone(f.candidate);
  const cycleEdit = cycle.chain[1];
  if (!cycleEdit) throw new Error("fixture edit missing");
  cycleEdit.previous_id = cycleEdit.id;
  await expect(calculateHistoryResourceCandidate(cycle, () => undefined)).rejects.toThrow("循环");
});

it("提交丢确认后从持久缺口继续，换代和未封口版本不会继续提交", async () => {
  const f = await sample();
  let saved = false,
    writes = 0;
  const access = {
    read: async () =>
      saved ? { phase: "prepared" as const, ready: true, chain: [] } : f.candidate,
    commit: async () => {
      writes++;
      saved = true;
      throw new Error("ack lost");
    },
    check: () => undefined,
  };
  await expect(prepareHistoryResources(access)).rejects.toThrow("ack lost");
  expect(await prepareHistoryResources(access)).toBe(true);
  expect(writes).toBe(1);
  expect(
    await prepareHistoryResources({
      ...access,
      read: async () => ({ phase: "pending", ready: false, chain: [] }),
    })
  ).toBe(false);
  let active = true;
  await expect(
    prepareHistoryResources({
      ...access,
      read: async () => {
        active = false;
        return f.candidate;
      },
      check: () => {
        if (!active) throw new Error("DATABASE_REPLACED");
      },
    })
  ).rejects.toThrow("DATABASE_REPLACED");
  expect(writes).toBe(1);
});

it("已归档正文仍等待资源依据，重试后才报告历史准备完成", async () => {
  const f = await sample(),
    detail = {
      contentId: 7,
      createTime: 1,
      documentId: "doc",
      librarySourceId: "source",
      revision: "revision",
      stateHash: digest(f.after),
    },
    context = { database: "library", generation: "generation" };
  let available = false,
    saved: Awaited<ReturnType<typeof calculateHistoryResourceCandidate>> | undefined;
  const access = {
    readState: async () => null,
    readCache: async () => null,
    prepare: async () => ({ phase: "prepared" as const, prepared: true }),
    readResources: async (): Promise<HistoryResourceCandidate> =>
      saved
        ? { phase: "prepared", ready: true, chain: [] }
        : available
          ? f.candidate
          : { phase: "pending", ready: false, chain: [] },
    commitResources: async (value: NonNullable<typeof saved>) => {
      saved = value;
    },
    check: () => undefined,
  };
  expect(await prepareContentHistoryWithAccess(detail, context, access)).toEqual({
    phase: "pending",
    prepared: false,
  });
  available = true;
  expect(await prepareContentHistoryWithAccess(detail, context, access)).toEqual({
    phase: "prepared",
    prepared: true,
  });
  expect(saved?.value.stateHash).toBe(digest(f.after));
  expect(saved?.value.resources).toEqual([f.stable]);
  expect(saved?.value.unresolved).toEqual([digest(f.legacy)]);
});

it("归档等待期间换库后不读取或提交旧库资源依据", async () => {
  let active = true;
  const unavailable = async (): Promise<never> => {
    throw new Error("旧库资源端口不应继续执行");
  };
  await expect(
    prepareContentHistoryWithAccess(
      {
        contentId: 7,
        createTime: 1,
        documentId: "doc",
        librarySourceId: "source",
        revision: "revision",
        stateHash: "committed",
      },
      { database: "library", generation: "generation" },
      {
        readState: async () => null,
        readCache: async () => null,
        prepare: async () => {
          active = false;
          return { phase: "prepared", prepared: true };
        },
        readResources: unavailable,
        commitResources: unavailable,
        check: () => {
          if (!active) throw new Error("DATABASE_REPLACED");
        },
      }
    )
  ).rejects.toThrow("DATABASE_REPLACED");
});
