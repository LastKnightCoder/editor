import * as Y from "yjs";
import {
  CONTENT_ENTITY_NODE_CONTRACTS,
  isContentEntityReference,
  type ContentEntityReference,
} from "@tau/db-schema/content-identities";
import { NodeTree } from "./node-tree";

/** 删除节点仍保留在结构中，撤销和历史恢复需要同一份稳定引用。 */
export function collectNodeDocumentEntityReferences(doc: Y.Doc): ContentEntityReference[] {
  const tree = new NodeTree(doc),
    references = new Map<string, ContentEntityReference>();
  try {
    for (const [id] of tree.nodes) {
      const contract = tree.contract(id),
        entity = contract && CONTENT_ENTITY_NODE_CONTRACTS[contract.type];
      if (!entity || contract?.domain !== "editor-node" || contract.owner !== entity.owner)
        continue;
      const value = tree.properties(id).get("entityRef");
      const reference = value instanceof Y.AbstractType ? value.toJSON() : value;
      if (!isContentEntityReference(reference) || reference.kind !== entity.kind)
        throw new Error("正文实体槽缺少稳定身份");
      references.set(
        JSON.stringify([reference.sourceId, reference.kind, reference.entityId]),
        reference
      );
    }
    return [...references.values()];
  } finally {
    tree.dispose();
  }
}
