// @vitest-environment node
import * as Y from "yjs";
import { must } from "../../../test-support";
import { afterEach, expect, it } from "vitest";
import {
  prepareContentContract,
  prepareWhiteboardContract,
} from "@tau/db-schema/content-contracts";
import {
  collectWhiteboardDocumentResources,
  collectWhiteboardRelations,
  createWhiteboardDocument,
} from "@tau/collaboration";
import {
  fixture,
  create,
  pageParent,
  elementParent,
  converge,
  model,
  documents,
} from "../../../../../../../packages/collaboration/src/whiteboard-test-utils";
import {
  rebuildWhiteboardCheckpoint,
  shouldReclaimWhiteboard,
  prepareRoomCheckpoint,
} from "@tau/collaboration/whiteboard-checkpoint";

afterEach(() => documents.splice(0).forEach(doc => doc.destroy()));

it("共享房间有较多存活页时，少量临时页建删不更换基线", async () => {
  const { board } = await fixture();
  for (let count = 2; count < 32; count++)
    board.submit([{ type: "create_page", title: "存活页" }], null);
  const identity = { documentId: "shared-board", baselineId: "shared-base", epoch: 0 };
  const shared = await createWhiteboardDocument(identity, Y.encodeStateAsUpdate(board.doc));
  documents.push(shared);
  const working = model(Y.encodeStateAsUpdate(shared));
  const before = working.read();
  // 每次关闭仅清理一个墓碑，不应让其余离线成员反复处理换代。
  for (let count = 0; count < 2; count++) {
    const id = working.submit([{ type: "create_page", title: "临时页" }], null).createdIds[0];
    working.submit([{ type: "remove_page", id, observedElementIds: [] }], null);
    const state = Y.encodeStateAsUpdate(working.doc);
    expect(await prepareRoomCheckpoint(state, identity)).toBeNull();
    expect(working.read()).toEqual(before);
  }
});

it.each([
  { live: 32, deleted: 10 },
  { live: 63, deleted: 1 },
])("共享房间释放显著计数或已满额度后允许回收（%j）", async ({ live, deleted }) => {
  const { board } = await fixture();
  for (let count = 2; count < live; count++)
    board.submit([{ type: "create_page", title: "存活页" }], null);
  for (let count = 0; count < deleted; count++) {
    const id = board.submit([{ type: "create_page", title: "临时页" }], null).createdIds[0];
    board.submit([{ type: "remove_page", id, observedElementIds: [] }], null);
  }
  const identity = { documentId: "shared-board", baselineId: "shared-base", epoch: 0 };
  const shared = await createWhiteboardDocument(identity, Y.encodeStateAsUpdate(board.doc));
  documents.push(shared);
  const candidate = must(await prepareRoomCheckpoint(Y.encodeStateAsUpdate(shared), identity));
  const restored = model(candidate.state);
  expect(restored.read()).toEqual(board.read());
  expect(restored.pages.size).toBe(board.read().pages.length);
  expect(restored.doc.getMap("meta").get("epoch")).toBe(identity.epoch + 1);
});

it("编码达到半额时，回收一个低用量正文根也不能绕过换代收益门槛", async () => {
  const { board, rich, page } = await fixture();
  const paragraph = await prepareContentContract("example", {
    type: "paragraph",
    kind: "block",
    dataVersion: 1,
  });
  await board.installContracts({ [paragraph.id]: paragraph.contract });
  const id = create(board, rich, pageParent(page), null, [
    { type: "paragraph", tauContract: paragraph.id, children: [{ text: "临时正文" }] },
  ]);
  board.submit([{ type: "remove_nodes", ids: [id] }], null);
  board.title.insert(0, "x".repeat(4 * 1024 * 1024));
  const identity = { documentId: "shared-board", baselineId: "shared-base", epoch: 0 };
  const shared = await createWhiteboardDocument(identity, Y.encodeStateAsUpdate(board.doc));
  documents.push(shared);
  expect(await prepareRoomCheckpoint(Y.encodeStateAsUpdate(shared), identity)).toBeNull();
});

it("重建检查点保留恢复区祖先、富文本与未知插件数据，清理不可达软删墓碑", async () => {
  const { board, shape, container, rich, page, secondPage } = await fixture();
  const paragraph = await prepareContentContract("example", {
    type: "paragraph",
    kind: "block",
    dataVersion: 1,
  });
  const asset = await prepareWhiteboardContract("unknown", {
    type: "unknown.attachment",
    dataVersion: 1,
    structure: { reference: "entity" },
    resources: [{ path: "image", kind: "image" }],
  });
  await board.installContracts({ [paragraph.id]: paragraph.contract, [asset.id]: asset.contract });
  const frame = create(board, container, pageParent(secondPage));
  const id = create(board, rich, elementParent(frame), null, [
    {
      type: "paragraph",
      tauContract: paragraph.id,
      collabId: "rich-body",
      children: [{ text: "富文本🌱\n", bold: true }],
    },
  ]);
  const recovered = create(board, shape, pageParent(secondPage));
  const deleted = create(board, asset.id, pageParent(secondPage));
  const target = {
    sourceId: "library",
    kind: "whiteboard-content" as const,
    entityId: "external-page",
  };
  board.submit(
    [
      { type: "set_data", id, patch: { plugin: { values: ["测试", 9] } } },
      { type: "set_entity", id: deleted, entity: target },
      { type: "set_data", id: deleted, patch: { image: "tau-collab-asset:retained" } },
      { type: "remove_nodes", ids: [deleted] },
      {
        type: "set_presentation",
        before: [],
        after: [
          {
            id: "seq",
            name: "演示",
            createTime: 1,
            updateTime: 2,
            frames: [{ id: "first", elements: [frame, id] }],
          },
        ],
      },
    ],
    null
  );
  const peer = model(Y.encodeStateAsUpdate(board.doc));
  peer.submit([{ type: "move_node", id: recovered, parent: pageParent(page) }], null);
  board.submit([{ type: "remove_page", id: page, observedElementIds: [] }], null);
  await converge([board, peer]);
  for (let i = 0; i < 40; i++)
    board.submit(
      [
        { type: "set_data", id, patch: { last: String(i).repeat(500) } },
        { type: "move_node", id, parent: i % 2 ? elementParent(frame) : pageParent(secondPage) },
      ],
      null
    );
  const before = Y.encodeStateAsUpdate(board.doc);
  const next = await rebuildWhiteboardCheckpoint(before);
  expect(next).not.toBeNull();
  const restored = model(must(next));
  expect(restored.read()).toEqual(board.read());
  expect(restored.read().recovery.map(node => node.id)).toEqual([recovered]);
  // 已删页 page 因承接恢复区元素 recovered 必须保留；不可达软删元素 deleted 已被清理
  expect(restored.pages.get(page)?.toJSON()).toEqual(board.pages.get(page)?.toJSON());
  expect(restored.elements.has(deleted)).toBe(false);
  expect(collectWhiteboardDocumentResources(restored.doc)).toEqual([]);
  expect(collectWhiteboardRelations(restored, true).map(ref => ref.target)).not.toContainEqual(
    target
  );
  const richText = restored.read().pages[0].children.find(node => node.id === frame)?.children[0];
  expect(richText?.body).toMatchObject([{ children: [{ text: "富文本🌱\n", bold: true }] }]);
  expect(richText?.data.plugin).toEqual({ values: ["测试", 9] });
  const origin = {};
  const history = restored.createUndoManager({ trackedOrigins: new Set([origin]) });
  const initial = restored.read();
  restored.submit([{ type: "move_node", id, parent: pageParent(secondPage) }], origin);
  const moved = restored.read();
  history.undo();
  expect(restored.read()).toEqual(initial);
  history.redo();
  expect(restored.read()).toEqual(moved);
  history.destroy();
  expect(Y.encodeStateAsUpdate(board.doc)).toEqual(before);
});

it("共享房间和没有回收收益的本机检查点保持原样", async () => {
  const { board } = await fixture();
  const state = Y.encodeStateAsUpdate(board.doc);
  expect(await rebuildWhiteboardCheckpoint(state)).toBeNull();
  const shared = await createWhiteboardDocument(
    { documentId: "doc", baselineId: "shared", epoch: 3 },
    state
  );
  try {
    expect(await rebuildWhiteboardCheckpoint(Y.encodeStateAsUpdate(shared))).toBeNull();
  } finally {
    shared.destroy();
  }
});

it("低字节高墓碑场景触发清理：无存活后代的已删页、已删元素与失效导图联系线一并回收", async () => {
  const { board, page, secondPage } = await fixture();
  const mindContract = await prepareWhiteboardContract("host.whiteboard", {
    type: "mind-node",
    dataVersion: 1,
    structure: { text: "richtext" },
  });
  const arrowContract = await prepareWhiteboardContract("host.whiteboard", {
    type: "arrow",
    dataVersion: 1,
    structure: { text: "richtext", canBeContained: false },
  });
  await board.installContracts({
    [mindContract.id]: mindContract.contract,
    [arrowContract.id]: arrowContract.contract,
  });
  const m1 = create(board, mindContract.id, pageParent(secondPage));
  const m2 = create(board, mindContract.id, pageParent(secondPage));
  const rel = create(board, arrowContract.id, pageParent(secondPage));
  board.submit(
    [
      {
        type: "set_data",
        id: rel,
        patch: { source: { bindId: m1 }, target: { bindId: m2 } },
      },
      { type: "remove_nodes", ids: [m2] },
      { type: "remove_page", id: page, observedElementIds: [] },
    ],
    null
  );
  // 模拟反复建删页面达到半数上限但字节数远低于 4 MiB
  for (let i = 0; i < 32; i++) {
    const extraId = crypto.randomUUID();
    board.submit([{ type: "create_page", id: extraId, title: `p${i}` }], null);
    board.submit([{ type: "remove_page", id: extraId, observedElementIds: [] }], null);
  }
  const beforeBytes = Y.encodeStateAsUpdate(board.doc);
  expect(beforeBytes.length).toBeLessThan(4 * 1024 * 1024);
  expect(shouldReclaimWhiteboard(board, beforeBytes.length)).toBe(true);

  const next = await rebuildWhiteboardCheckpoint(beforeBytes);
  expect(next).not.toBeNull();
  const restored = model(must(next));
  // 不可达已删页与已删节点、失效导图联系线均已回收（不会复活）
  expect(restored.pages.size).toBe(1);
  expect(restored.elements.has(m1)).toBe(true);
  expect(restored.elements.has(m2)).toBe(false);
  expect(restored.elements.has(rel)).toBe(false);
  expect(restored.read().pages[0].children.map(n => n.id)).toEqual([m1]);
});
