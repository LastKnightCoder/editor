import type Database from "better-sqlite3";
import { createHash } from "../crypto";
import type { Buffer } from "../bytes";
import * as Y from "yjs";
import { readDocumentIdentity, readNodeDocument, type ContentNode } from "@tau/collaboration";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { canonicalJson, sqlValue, type ReplicationProfile } from "@tau/db-schema/replication";
import type { createContentDocumentTable } from "./content-document";
import type { CapturedRow } from "../driver";
import type { ReplicaProjector } from "../projections";
import { retainedReferenceCount, readCodecRetentions } from "./retained-references";
import { withReplicaInstallScope } from "../install-scope";
import { historyReplicaProjection } from "./history-projection";
import { diaryContentProjection } from "./diary-content-projection";

/** 只有完整协同结构是正文事实；格式、摘要和可读正文在原提交中派生。 */
export function contentReplicaProjection(
  db: Database.Database,
  profile: ReplicationProfile,
  access: {
    documents: ReturnType<typeof createContentDocumentTable>;
    count(content: ContentNode[]): number;
  }
): ReplicaProjector {
  const referenceCount = retainedReferenceCount(db, profile, "contents");
  const localPins = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_assistant_content_pin'")
    .get()
    ? db
        .prepare(
          "SELECT count(*) FROM task_assistant_content_pin p JOIN contents c ON c.id=p.content_id AND c.create_time=p.content_created_at WHERE c.id=?"
        )
        .safeIntegers(true)
        .pluck()
    : undefined;
  const hasArticles = profile.tables.some(table => table.name === "articles");
  const history = historyReplicaProjection(db, profile);
  const diary = diaryContentProjection(db, profile);
  const projectionDatabase = new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => target.prepare(sql).safeIntegers(false);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const watched = new Map(
    profile.tables
      .map(
        table =>
          [
            table.name,
            table.columns.flatMap((column, index) => {
              const field = table.fields.find(
                field =>
                  field.reference?.table === "contents" &&
                  field.reference.columns[field.columns.indexOf(column.name)] === "id"
              );
              if (
                (table.name === "contents" && column.name === "id") ||
                (table.name === "content_document_states" && column.name === "content_id") ||
                field
              )
                return [{ index, field, columns: table.columns }];
              return [];
            }),
          ] as const
      )
      .filter(([, indices]) => indices.length > 0)
  );
  const read =
    db.prepare(`SELECT d.document_id,d.revision,s.projection_revision,s.state_hash,s.state
    FROM content_documents d JOIN content_document_states s ON s.content_id=d.content_id WHERE d.content_id=?`);
  const tables = [
    "contents",
    "content_documents",
    "content_document_states",
    "content_contract_definitions",
    "content_document_blocks",
    "content_document_node_blocks",
    "content_document_block_counts",
    "content_entity_relations",
    ...(hasArticles ? ["articles"] : []),
    ...history.tables,
    ...(diary?.tables ?? []),
  ];
  const sources = (changes: readonly CapturedRow[] | undefined) => {
    if (changes === undefined)
      return (db.prepare("SELECT id FROM contents ORDER BY id").pluck().all() as bigint[]).map(
        Number
      );
    const ids = new Set<number>();
    for (const change of changes) {
      const indices = watched.get(change.table);
      if (!indices) continue;
      for (const value of indices.flatMap(({ index, field, columns }) =>
        [change.oldValues, change.newValues].flatMap(values => {
          const reference = field?.reference;
          if (reference) {
            const parts = field.columns.map(
              column => values[columns.findIndex(item => item.name === column)]
            );
            if (
              parts.every(part => part !== undefined) &&
              reference.emptyValues?.some(
                empty =>
                  canonicalJson(empty) === canonicalJson(parts.map(part => sqlValue(part ?? null)))
              )
            )
              return [];
          }
          return [values[index]];
        })
      ))
        if (typeof value === "number" || typeof value === "bigint") {
          const id = Number(value);
          if (!Number.isSafeInteger(id) || id <= 0) throw new Error("正文复制地址超过本机范围");
          ids.add(id);
        }
    }
    return [...ids];
  };
  return {
    tables,
    apply(changes) {
      let changed = false;
      const retentions = readCodecRetentions(db, profile, "contents"),
        affected = new Set(sources(changes));
      const diaryTargets = diary?.targets(changes);
      for (const id of diaryTargets?.contents ?? []) affected.add(id);
      if (changes?.some(change => retentions.tables.has(change.table)))
        for (const id of retentions.addresses) affected.add(id);
      for (const contentId of affected) {
        const references =
          referenceCount(contentId) +
          (retentions.counts.get(contentId) ?? 0) +
          Number(localPins?.get(contentId) ?? 0n) -
          (diary?.aliases(contentId) ?? 0);
        if (!Number.isSafeInteger(references) || references < 0)
          throw new Error("正文持有计数无效");
        changed =
          Boolean(
            db
              .prepare("UPDATE contents SET ref_count=? WHERE id=? AND ref_count IS NOT ?")
              .run(references, contentId, references).changes
          ) || changed;
        const row = read.get(contentId) as
          | {
              document_id: string;
              revision: string;
              projection_revision: string;
              state_hash: string;
              state: Buffer;
            }
          | undefined;
        if (!row) continue;
        const hash = createHash("sha256").update(row.state).digest("hex");
        const pending = Boolean(
          db
            .prepare("SELECT 1 FROM content_document_intents WHERE content_id=? LIMIT 1")
            .get(contentId)
        );
        const titlePending =
          hasArticles &&
          !pending &&
          Boolean(db.prepare("SELECT 1 FROM articles WHERE content_id=? LIMIT 1").get(contentId));
        if (row.state_hash === hash && row.projection_revision === row.revision && !titlePending)
          continue;
        const doc = new Y.Doc({ gc: false });
        try {
          Y.applyUpdate(doc, row.state);
          if (
            doc.store.pendingStructs ||
            doc.store.pendingDs ||
            readDocumentIdentity(doc).documentId !== row.document_id
          )
            throw new Error("复制正文的完整结构或稳定身份不匹配，原输入保留");
          const snapshot = readNodeDocument(doc);
          const contracts = doc.getMap("node-tree:contracts").toJSON() as ContentContractDictionary;
          if (
            hasArticles &&
            !pending &&
            db
              .prepare("SELECT 1 FROM articles WHERE content_id=? AND title IS NOT ? LIMIT 1")
              .get(contentId, snapshot.title)
          )
            withReplicaInstallScope(db, () => {
              changed =
                Boolean(
                  db
                    .prepare("UPDATE articles SET title=? WHERE content_id=? AND title IS NOT ?")
                    .run(snapshot.title, contentId, snapshot.title).changes
                ) || changed;
            });
          if (row.state_hash === hash && row.projection_revision === row.revision) continue;
          const saved = access.documents.commit(
            projectionDatabase,
            contentId,
            { documentId: row.document_id, content: snapshot.content as ContentNode[], contracts },
            {
              expectedRevision: row.revision,
              installDocument: true,
              projection: true,
              preserveUpdateTime: true,
              applyRelations: () => undefined,
              count: access.count(snapshot.content),
            }
          );
          db.prepare(
            "UPDATE content_documents SET state_established=1 WHERE content_id=? AND state_established=0"
          ).run(contentId);
          db.prepare(
            "UPDATE content_document_states SET projection_revision=?,state_hash=? WHERE content_id=?"
          ).run(saved.revision, hash, contentId);
          changed = true;
        } finally {
          doc.destroy();
        }
      }
      const historyTables = history.apply(changes);
      if (diary && diaryTargets) changed = diary.apply(diaryTargets.ids) || changed;
      return changed ? tables : historyTables;
    },
  };
}
