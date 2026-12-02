import { expect, it } from "vitest";
import * as Y from "yjs";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { nativeValue, sqlValue, canonicalJson } from "@tau/db-schema/replication";
import { createNodeDocument, readNodeDocument } from "./node-document";
import { NodeTree } from "./node-tree";
import { collectNodeDocumentEntityReferences } from "./content-entity-references";
import { nodeDocumentReferenceReplicaCodec } from "./replica-codecs";

it("删除的内嵌节点保留稳定引用，正文类型不改写来源或生成新 Yjs 身份", async () => {
  const contract = await prepareContentContract("host.whiteboard", {
    type: "whiteboard",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
  });
  const reference = {
    sourceId: "original-source",
    kind: "whiteboard-content" as const,
    entityId: "page-id",
  };
  const doc = await createNodeDocument(
    { documentId: "body", baselineId: "original-baseline", epoch: 0 },
    {
      title: "body",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        {
          type: "whiteboard",
          collabId: "embed",
          tauContract: contract.id,
          entityRef: reference,
          children: [{ text: "" }],
        },
      ],
    },
    { [contract.id]: contract.contract }
  );
  const tree = new NodeTree(doc);
  try {
    expect(collectNodeDocumentEntityReferences(doc)).toEqual([reference]);
    const before = Y.encodeStateAsUpdate(doc),
      state = { kind: "values" as const, values: [sqlValue(before)] };
    const references = nodeDocumentReferenceReplicaCodec.references?.(state);
    expect(references).toEqual([
      {
        required: false,
        target: {
          table: "entity_identities",
          birth: "keyed",
          key: canonicalJson([
            ["entity_id", { kind: "values", values: [sqlValue("page-id")] }],
            ["entity_kind", { kind: "values", values: [sqlValue("whiteboard-content")] }],
          ]),
        },
      },
    ]);
    expect(nativeValue(nodeDocumentReferenceReplicaCodec.toSql(state)[0])).toEqual(before);
    const deletion = tree.removeNodes(["embed"], "local");
    expect(readNodeDocument(doc).content).toEqual([]);
    expect(collectNodeDocumentEntityReferences(doc)).toEqual([reference]);
    if (!deletion) throw new Error("deletion absent");
    tree.restoreRemoval(["embed"], deletion, "local");
    expect(readNodeDocument(doc).content[0].entityRef).toEqual(reference);
  } finally {
    tree.dispose();
    doc.destroy();
  }
});

it("同名插件节点不认领宿主实体槽，旧数字地址不能冒充稳定实体引用", async () => {
  for (const owner of ["plugin.example", "host.whiteboard"]) {
    const contract = await prepareContentContract(owner, {
      type: "whiteboard",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
    });
    const doc = await createNodeDocument(
      { documentId: "body", baselineId: "base", epoch: 0 },
      {
        title: "",
        bannerBg: "",
        bannerPosition: "center",
        content: [
          {
            type: "whiteboard",
            collabId: "embed",
            tauContract: contract.id,
            entityRef: 42,
            children: [{ text: "" }],
          },
        ],
      },
      { [contract.id]: contract.contract }
    );
    try {
      if (owner === "host.whiteboard")
        expect(() => collectNodeDocumentEntityReferences(doc)).toThrow("稳定身份");
      else expect(collectNodeDocumentEntityReferences(doc)).toEqual([]);
    } finally {
      doc.destroy();
    }
  }
});
