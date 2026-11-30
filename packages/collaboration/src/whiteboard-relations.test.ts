import { afterEach, expect, it } from "vitest";
import { prepareContentContract, NODE_CONTRACT_PROPERTY } from "@tau/db-schema/content-contracts";
import { collectWhiteboardRelations, whiteboardRelationKey } from "./whiteboard-relations";
import { fixture, create, pageParent, documents } from "./whiteboard-test-utils";

afterEach(() => documents.splice(0).forEach(doc => doc.destroy()));

it("视频来源只记业务引用，不进入白板历史持有，真实实体持有仍保留", async () => {
  const { board, page, rich } = await fixture();
  const video = await prepareContentContract("host.video-timestamp", {
    type: "video-timestamp",
    dataVersion: 1,
    kind: "inline",
    isVoid: true,
  });
  const embedded = await prepareContentContract("host.whiteboard", {
    type: "whiteboard",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
  });
  await board.installContracts({ [video.id]: video.contract, [embedded.id]: embedded.contract });
  const id = create(board, rich, pageParent(page), "seed", []);
  const source = { sourceId: "source", kind: "video-note", entityId: "video" };
  const target = { sourceId: "source", kind: "whiteboard-content", entityId: "page" };
  board.richText(id).insertNode(
    {
      type: "video-timestamp",
      collabId: "stamp",
      tauContract: video.id,
      time: 3,
      source,
      children: [{ text: "" }],
    },
    null,
    0,
    "seed",
    true
  );
  board.richText(id).insertNode(
    {
      type: "whiteboard",
      collabId: "embed",
      tauContract: embedded.id,
      entityRef: target,
      children: [{ text: "" }],
    },
    null,
    1,
    "seed",
    true
  );
  expect(collectWhiteboardRelations(board).map(ref => ref.target)).toEqual([source, target]);
  expect(collectWhiteboardRelations(board, true).map(ref => ref.target)).toEqual([target]);
  board.submit([{ type: "remove_nodes", ids: [id] }], {});
  expect(collectWhiteboardRelations(board)).toEqual([]);
  expect(collectWhiteboardRelations(board, true).map(ref => ref.target)).toEqual([target]);
});

it.skipIf(process.env.TAU_VIDEO_NOTE_STRESS !== "1")(
  "大量视频引用移入删除池后，业务关系清空且不遗留来源历史持有",
  async () => {
    const { board, page, rich } = await fixture();
    const video = await prepareContentContract("host.video-timestamp", {
      type: "video-timestamp",
      dataVersion: 1,
      kind: "inline",
      isVoid: true,
    });
    await board.installContracts({ [video.id]: video.contract });
    const id = create(board, rich, pageParent(page), "seed", []);
    for (let index = 0; index < 1000; index++)
      board.richText(id).insertNode(
        {
          type: "video-timestamp",
          collabId: `video-${index}`,
          tauContract: video.id,
          time: index,
          source: { sourceId: "library", kind: "video-note", entityId: `source-${index}` },
          children: [{ text: "" }],
        },
        null,
        index,
        "seed",
        true
      );
    expect(new Set(collectWhiteboardRelations(board).map(ref => ref.target.entityId)).size).toBe(
      1000
    );
    expect(collectWhiteboardRelations(board, true)).toEqual([]);
    board.submit([{ type: "remove_nodes", ids: [id] }], {});
    expect(collectWhiteboardRelations(board)).toEqual([]);
    expect(collectWhiteboardRelations(board, true)).toEqual([]);
    console.info("[video relation stress] references=1000, retainedVideoSources=0");
  },
  60_000
);

it("同一文档多富文本根的同名节点分别记账，跨页移动不增账，删除只解除可见引用", async () => {
  const { board, page, secondPage, rich } = await fixture();
  const reference = await prepareContentContract("host.whiteboard", {
    type: "whiteboard",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
  });
  await board.installContracts({ [reference.id]: reference.contract });
  const body = [
    {
      type: "whiteboard",
      collabId: "same-node",
      [NODE_CONTRACT_PROPERTY]: reference.id,
      entityRef: { sourceId: "source", kind: "whiteboard-content", entityId: "target" },
      children: [{ text: "" }],
    },
  ];
  const first = create(board, rich, pageParent(page), "seed", []);
  const second = create(board, rich, pageParent(page), "seed", []);
  for (const id of [first, second]) board.richText(id).insertNode(body[0], null, 0, "seed", true);
  const before = collectWhiteboardRelations(board);
  expect(before).toHaveLength(2);
  expect(new Set(before.map(ref => ref.rootId)).size).toBe(2);
  expect(before.map(ref => ref.nodeId)).toEqual(["same-node", "same-node"]);
  expect(new Set(before.map(whiteboardRelationKey)).size).toBe(2);
  board.submit([{ type: "move_node", id: first, parent: pageParent(secondPage) }], {});
  expect(collectWhiteboardRelations(board).map(whiteboardRelationKey).sort()).toEqual(
    before.map(whiteboardRelationKey).sort()
  );
  board.submit([{ type: "remove_nodes", ids: [first] }], {});
  expect(collectWhiteboardRelations(board)).toHaveLength(1);
  expect(collectWhiteboardRelations(board, true).map(whiteboardRelationKey).sort()).toEqual(
    before.map(whiteboardRelationKey).sort()
  );
});
