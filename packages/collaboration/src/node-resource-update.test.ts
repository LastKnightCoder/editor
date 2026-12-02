import * as Y from "yjs";
import { expect, it } from "vitest";
import { createNodeDocument, readNodeDocument, validateNodeDocument } from "./node-document";
import { readDocumentIdentity } from "./document-version";
import { NodeTree } from "./node-tree";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { prepareNodeResourceUpdate } from "./node-resource-update";
import { nodeDocumentResourceReplicaCodec } from "./replica-codecs";
import { sqlValue } from "@tau/db-schema/replication";

it("资源改写保留原节点和基线、普通属性及删除节点，失败不会改变输入文档", async () => {
  const image = await prepareContentContract("test.image", {
    type: "image",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
    resources: [{ path: "url", kind: "image", preview: "previewUrl" }],
  });
  const doc = await createNodeDocument(
    { documentId: "document", baselineId: "baseline", epoch: 0 },
    {
      title: "原题",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        {
          type: "image",
          collabId: "first",
          tauContract: image.id,
          url: "~/.editor/resources/a.png",
          previewUrl: "~/.editor/resources/b.png",
          untyped: "~/.editor/resources/a.png",
          children: [{ text: "" }],
        },
        {
          type: "image",
          collabId: "deleted",
          tauContract: image.id,
          url: "~/.editor/resources/deleted.png",
          children: [{ text: "" }],
        },
      ],
    },
    { [image.id]: image.contract },
    { allowLocalResources: true }
  );
  const tree = new NodeTree(doc);
  try {
    tree.removeNode("deleted", "user");
    const before = Y.encodeStateAsUpdate(doc),
      identity = readDocumentIdentity(doc);
    const values = new Map([
      ["~/.editor/resources/a.png", `tau-resource:${"a".repeat(64)}`],
      ["~/.editor/resources/b.png", `tau-resource:${"b".repeat(64)}`],
      ["~/.editor/resources/deleted.png", `tau-resource:${"c".repeat(64)}`],
    ]);
    await expect(
      prepareNodeResourceUpdate(
        before,
        async () => {
          throw new Error("missing resource");
        },
        () => undefined
      )
    ).rejects.toThrow("missing resource");
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    const update = await prepareNodeResourceUpdate(
      before,
      async reference => values.get(reference) ?? reference,
      () => undefined
    );
    if (!update) throw new Error("missing resource delta");
    Y.applyUpdate(doc, update);
    expect(readDocumentIdentity(doc)).toEqual(identity);
    expect(readNodeDocument(doc).content[0]).toMatchObject({
      collabId: "first",
      url: values.get("~/.editor/resources/a.png"),
      previewUrl: values.get("~/.editor/resources/b.png"),
      untyped: "~/.editor/resources/a.png",
    });
    expect(tree.isDeleted("deleted")).toBe(true);
    expect(tree.properties("deleted").get("url")).toBe(
      values.get("~/.editor/resources/deleted.png")
    );
    const refs = nodeDocumentResourceReplicaCodec.references?.({
      kind: "values",
      values: [sqlValue(Y.encodeStateAsUpdate(doc))],
    });
    expect(refs?.filter(ref => ref.target.table === "resource_blobs")).toHaveLength(3);
    await expect(validateNodeDocument(doc)).rejects.toThrow("共享资源");
    await validateNodeDocument(doc, undefined, undefined, { allowLocalResources: true });
    expect(
      await prepareNodeResourceUpdate(
        Y.encodeStateAsUpdate(doc),
        async reference => reference,
        () => undefined
      )
    ).toBeNull();
  } finally {
    tree.dispose();
    doc.destroy();
  }
});
