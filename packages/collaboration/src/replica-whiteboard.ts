import * as Y from "yjs";
import {
  nativeValue,
  sqlValue,
  canonicalJson,
  type ReplicaValueCodec,
  type FieldValue,
} from "@tau/db-schema/replication";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { collectWhiteboardRelations } from "./whiteboard-relations";
import { WhiteboardModel } from "./whiteboard-model";
import { assertStableDocumentIdentity } from "./node-document";
import { readDocumentIdentity } from "./document-version";

const roots = [
  "meta",
  "whiteboard:meta",
  "whiteboard:title",
  "whiteboard:pages",
  "whiteboard:presentations",
  "whiteboard:presentation-order",
  "whiteboard:page-order",
  "whiteboard:elements",
  "whiteboard:orders",
  "whiteboard:strings",
  "whiteboard:creations",
  "node-tree:contracts",
];

/** 主库同步必须在宿主提供的摘要校验后接纳模型，不能只信任投影 JSON。 */
export function whiteboardReplicaCodec(
  verifyContracts: (value: unknown) => ContentContractDictionary
): ReplicaValueCodec {
  const open = (value: FieldValue) => {
    const encoded = value.kind === "values" && value.values.length === 1 && value.values[0],
      raw = encoded && nativeValue(encoded);
    if (!(raw instanceof Uint8Array)) throw new Error("白板状态必须是单列二进制");
    const doc = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(doc, raw);
      if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("白板状态缺少先行结构");
      const model = new WhiteboardModel(doc),
        dictionary = verifyContracts(model.contracts.toJSON());
      model.validateWithContracts(dictionary);
      const allowed = new Set(roots);
      for (const record of model.elements.values()) {
        const binding = record.get("fieldBindings") as { body?: { mode: string; rootId: string } };
        if (binding.body?.mode === "richtext") {
          const prefix =
            binding.body.rootId === "content"
              ? "node-tree"
              : `node-tree:roots:${binding.body.rootId}`;
          for (const suffix of ["nodes", "root", "creations", "segments"])
            allowed.add(`${prefix}:${suffix}`);
        }
      }
      if ([...doc.share.keys()].some(key => !allowed.has(key)))
        throw new Error("白板包含未声明的文档根");
      if (doc.share.has("meta")) {
        const meta = doc.getMap("meta");
        if (
          readDocumentIdentity(doc).version !== 3 ||
          meta.get("kind") !== "whiteboard" ||
          meta._start !== null ||
          [...meta.keys()].some(
            key => !["version", "kind", "documentId", "baselineId", "epoch"].includes(key)
          )
        )
          throw new Error("白板共享信封类型无效");
      }
      return model;
    } catch (error) {
      doc.destroy();
      throw error;
    }
  };
  const close = (model: WhiteboardModel) => {
    model.dispose();
    model.doc.destroy();
  };
  const merged = (left: FieldValue, right: FieldValue) => {
    const prior = open(left),
      candidateDoc = new Y.Doc({ gc: false });
    let candidate: WhiteboardModel | undefined;
    try {
      Y.applyUpdate(candidateDoc, Y.encodeStateAsUpdate(prior.doc));
      const value = right.kind === "values" && right.values[0],
        raw = value && nativeValue(value);
      if (!(raw instanceof Uint8Array)) throw new Error("白板增量无效");
      Y.applyUpdate(candidateDoc, raw);
      const encoded: FieldValue = {
        kind: "values",
        values: [sqlValue(Y.encodeStateAsUpdate(candidateDoc))],
      };
      candidate = open(encoded);
      candidate.validateWithContracts(verifyContracts(candidate.contracts.toJSON()), prior);
      if (prior.doc.share.has("meta") !== candidate.doc.share.has("meta"))
        throw new Error("普通复制不能切换白板共享基线");
      if (prior.doc.share.has("meta")) {
        if (
          canonicalJson(readDocumentIdentity(prior.doc)) !==
          canonicalJson(readDocumentIdentity(candidate.doc))
        )
          throw new Error("普通复制不能切换白板共享基线");
        assertStableDocumentIdentity(candidate.doc, prior.doc);
      }
      return encoded;
    } finally {
      close(prior);
      candidateDoc.destroy();
      if (candidate) close(candidate);
    }
  };
  const toSql: ReplicaValueCodec["toSql"] = value => {
    const model = open(value);
    try {
      return [sqlValue(Y.encodeStateAsUpdate(model.doc))];
    } finally {
      close(model);
    }
  };
  return {
    fromSql(values, previous) {
      const next: FieldValue = { kind: "values", values };
      const model = open(next);
      try {
        if (previous) merged(previous, next);
        const before = previous && open(previous);
        try {
          return {
            kind: "values",
            values: [
              sqlValue(
                Y.encodeStateAsUpdate(
                  model.doc,
                  before ? Y.encodeStateVector(before.doc) : undefined
                )
              ),
            ],
          };
        } finally {
          if (before) close(before);
        }
      } finally {
        close(model);
      }
    },
    toSql,
    normalizeSql(values) {
      return toSql({ kind: "values", values });
    },
    merge: merged,
    references(value) {
      const model = open(value);
      try {
        return collectWhiteboardRelations(model, true).map(({ target }) => ({
          required: false,
          target: {
            table: "entity_identities",
            birth: "keyed",
            key: canonicalJson([
              ["entity_id", { kind: "values", values: [sqlValue(target.entityId)] }],
              ["entity_kind", { kind: "values", values: [sqlValue(target.kind)] }],
            ]),
          },
        }));
      } finally {
        close(model);
      }
    },
  };
}
