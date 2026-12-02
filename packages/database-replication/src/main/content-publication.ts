import type Database from "better-sqlite3";
import { readSqlValue, sqlValue, type ReplicationProfile } from "@tau/db-schema/replication";
import type { ReplicaPublicationPolicy } from "../publication-queue";
import { referencedPublicationScopes, isReplicaFieldPublished } from "../publication-queue";
import * as Y from "yjs";
import { createHash } from "../crypto";
import { Buffer } from "../bytes";
import { NODE_DOCUMENT_MAX_BYTES } from "@tau/collaboration";
import { collectNodeDocumentResources, isSafeResource } from "@tau/collaboration";
import { RESOURCE_REFERENCE_PREFIX, resourceReferenceId } from "@tau/db-schema/replication";

/** 正文存储类型的发布前提；业务表沿声明的引用关系自动归入对应范围。 */
export interface ContentPublicationCheckpoint {
  state: Uint8Array;
  hash: string;
  projectionRevision: string;
}
type ReadCheckpoint = (
  database: Database.Database,
  contentId: number
) => ContentPublicationCheckpoint | undefined;

function readCheckpoint(
  database: Database.Database,
  contentId: number
): ContentPublicationCheckpoint | undefined {
  const row = database
    .prepare(
      "SELECT projection_revision,state_hash,state FROM content_document_states WHERE content_id=?"
    )
    .get(contentId) as
    | { projection_revision: string; state_hash: string; state: Uint8Array }
    | undefined;
  if (!row) return;
  if (
    !(row.state instanceof Uint8Array || Buffer.isBuffer(row.state)) ||
    !row.state.byteLength ||
    row.state.byteLength > NODE_DOCUMENT_MAX_BYTES ||
    createHash("sha256").update(row.state).digest("hex") !== row.state_hash
  )
    throw new Error("正文检查点摘要或容量不一致，原数据已保留");
  return { projectionRevision: row.projection_revision, hash: row.state_hash, state: row.state };
}

export function createContentPublicationPolicy(read: ReadCheckpoint = readCheckpoint) {
  return function contentPublicationPolicy(
    database: Database.Database,
    profile?: ReplicationProfile
  ): ReplicaPublicationPolicy {
    const histories = Boolean(
      profile?.tables.some(table => table.name === "content_history_versions")
    );
    const resources = profile?.tables.some(table => table.name === "resource_blobs");
    const historyResources = profile?.tables.some(
      table => table.name === "content_history_resources"
    );
    const resourceReady = (state: Uint8Array) => {
      if (!resources) return true;
      const doc = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(doc, state);
        const banner = doc.getMap("meta").get("bannerBg");
        return collectNodeDocumentResources(doc).every(reference =>
          reference.startsWith(RESOURCE_REFERENCE_PREFIX)
            ? Boolean(
                database
                  .prepare("SELECT 1 FROM resource_blobs WHERE id=?")
                  .get(resourceReferenceId(reference))
              )
            : !reference.startsWith("tau-collab") &&
              (isSafeResource(reference) ||
                (reference === banner &&
                  /^(?:#|[a-z-]+$|(?:rgb|hsl)a?\(|(?:repeating-)?(?:linear|radial|conic)-gradient\(|var\(|url\()/i.test(
                    reference
                  ) &&
                  isSafeResource(reference, "bannerBg")))
        );
      } finally {
        doc.destroy();
      }
    };
    const localContentId = (scope: string) => {
      const ref: unknown = JSON.parse(scope);
      if (
        !Array.isArray(ref) ||
        ref.length !== 3 ||
        ref.some(value => typeof value !== "string") ||
        ref[0] !== "contents"
      )
        throw new Error("正文发布范围身份无效");
      const local = database
        .prepare(
          "SELECT local_key FROM replica_identity WHERE table_name=? AND global_key=? AND birth=?"
        )
        .pluck()
        .get(...ref) as string | undefined;
      if (!local) return;
      const key: unknown = JSON.parse(local);
      if (!Array.isArray(key) || key.length !== 1) throw new Error("正文发布本机地址无效");
      const value = readSqlValue(key[0]);
      if (value.kind !== "integer") throw new Error("正文发布本机地址不是整数");
      const contentId = Number(value.value);
      if (!Number.isSafeInteger(contentId) || contentId <= 0)
        throw new Error("正文发布本机地址超过范围");
      return contentId;
    };
    return {
      scopes: (event, current) => referencedPublicationScopes(event, current, "contents"),
      ready(scope) {
        const contentId = localContentId(scope);
        if (contentId === undefined) throw new Error("正文发布范围尚未映射到本机");
        const content = database
          .prepare(
            "SELECT d.revision,d.format_version,EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=c.id) AS shared,EXISTS(SELECT 1 FROM content_document_intents i WHERE i.content_id=c.id) AS pending FROM contents c LEFT JOIN content_documents d ON d.content_id=c.id WHERE c.id=?"
          )
          .get(contentId) as
          | {
              revision: string | null;
              format_version: number | bigint | null;
              shared: number | bigint;
              pending: number | bigint;
            }
          | undefined;
        if (!content) return true;
        if (
          !content.revision ||
          ![4, 5].includes(Number(content.format_version)) ||
          Boolean(content.shared) ||
          Boolean(content.pending)
        )
          return false;
        if (
          histories &&
          database
            .prepare(`SELECT 1 FROM content_history_versions v JOIN content_documents d USING(document_id)
          WHERE d.content_id=? AND json_extract(v.metadata,'$.kind')='edit'
          AND json_extract(v.metadata,'$.sealed') IS NOT 1 LIMIT 1`)
            .get(contentId)
        )
          return false;
        const checkpoint = read(database, contentId);
        return Boolean(
          checkpoint &&
          resourceReady(checkpoint.state) &&
          (!historyResources ||
            !database
              .prepare(
                `SELECT 1 FROM content_history_versions v JOIN content_documents d USING(document_id) LEFT JOIN content_history_resources r ON r.version_id=v.id WHERE d.content_id=? AND r.version_id IS NULL LIMIT 1`
              )
              .get(contentId)) &&
          checkpoint.projectionRevision === content.revision &&
          (!histories ||
            (profile &&
              isReplicaFieldPublished(
                database,
                profile,
                "content_document_states",
                [sqlValue(BigInt(contentId))],
                "state"
              )) ||
            database
              .prepare(`
        SELECT 1 FROM content_documents d WHERE d.content_id=?
        AND (EXISTS(SELECT 1 FROM content_document_history_receipts h WHERE h.content_id=d.content_id AND h.state_hash=?)
          ${historyResources ? "OR EXISTS(SELECT 1 FROM content_history_versions v JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=d.document_id AND json_extract(r.data,'$.stateHash')=?)" : ""})`)
              .get(contentId, checkpoint.hash, ...(historyResources ? [checkpoint.hash] : [])))
        );
      },
      receivable(scope) {
        const id = localContentId(scope);
        if (id === undefined) return true;
        return !database
          .prepare(
            "SELECT 1 FROM content_document_intents WHERE content_id=? UNION ALL SELECT 1 FROM collaboration_bindings WHERE content_id=? LIMIT 1"
          )
          .get(id, id);
      },
    };
  };
}
