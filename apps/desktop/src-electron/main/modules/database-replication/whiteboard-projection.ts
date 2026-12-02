import type Database from "better-sqlite3";
import * as Y from "yjs";
import { WhiteboardModel } from "@tau/collaboration";
import { validateContentContractsSync } from "@tau/db-schema/content-contracts-node";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import { WhiteboardDocumentRepository } from "../whiteboard-documents/repository";
import type { ReplicaProjector } from "@tau/database-replication/projections";

export function whiteboardReplicaProjection(
  database: Database.Database,
  profile: ReplicationProfile
): ReplicaProjector {
  const db = new Proxy(database, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => target.prepare(sql).safeIntegers(false);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const repository = new WhiteboardDocumentRepository(db, ""),
    table = profile.tables.find(table => table.name === "whiteboard_documents");
  const documentIndex = table?.columns.findIndex(column => column.name === "document_id") ?? -1;
  const pages = profile.tables.find(table => table.name === "white_board_contents"),
    pageIndex = pages?.columns.findIndex(column => column.name === "page_key") ?? -1;
  const tables = [
    "whiteboard_documents",
    "white_boards",
    "white_board_contents",
    "whiteboard_document_pages",
    "whiteboard_entity_relations",
  ];
  return {
    tables,
    apply(changes) {
      const ids = new Set<string>();
      if (changes === undefined)
        for (const id of db
          .prepare("SELECT document_id FROM whiteboard_documents")
          .pluck()
          .all() as string[])
          ids.add(id);
      else
        for (const row of changes) {
          if (row.table === table?.name)
            for (const value of [row.oldValues[documentIndex], row.newValues[documentIndex]])
              if (typeof value === "string") ids.add(value);
          if (row.table === pages?.name)
            for (const value of [row.oldValues[pageIndex], row.newValues[pageIndex]])
              if (typeof value === "string") {
                const key: unknown = JSON.parse(value);
                if (
                  !Array.isArray(key) ||
                  key.length !== 2 ||
                  key.some(item => typeof item !== "string")
                )
                  throw new Error("白板页稳定槽位无效");
                ids.add(key[0]);
              }
        }
      let changed = false;
      for (const id of ids) {
        const state = db
          .prepare("SELECT state FROM whiteboard_documents WHERE document_id=?")
          .pluck()
          .get(id);
        if (state === undefined) continue;
        if (!(state instanceof Uint8Array)) throw new Error("白板协同状态缺失");
        const doc = new Y.Doc({ gc: false }),
          model = new WhiteboardModel(doc);
        try {
          Y.applyUpdate(doc, state);
          model.validateWithContracts(validateContentContractsSync(model.contracts.toJSON()));
          changed = repository.replicate(id, model) || changed;
        } finally {
          model.dispose();
          doc.destroy();
        }
      }
      const counts = db
        .prepare(`SELECT c.id,
        (SELECT count(*) FROM whiteboard_document_pages p JOIN whiteboard_documents d USING(document_id) WHERE p.content_id=c.id AND d.board_id IS NOT NULL)+
        (SELECT count(*) FROM content_entity_relations r JOIN library_identity l ON l.source_id=r.source_id AND l.id=1 JOIN entity_identities e ON e.entity_kind=r.entity_kind AND e.entity_id=r.entity_id
          WHERE r.entity_kind='whiteboard-content' AND e.local_id=c.id AND e.created_at=c.create_time AND e.retired_at IS NULL)+
        (SELECT count(*) FROM whiteboard_entity_relations r JOIN library_identity l ON l.source_id=r.source_id AND l.id=1 JOIN entity_identities e ON e.entity_kind=r.entity_kind AND e.entity_id=r.entity_id
          WHERE r.entity_kind='whiteboard-content' AND e.local_id=c.id AND e.created_at=c.create_time AND e.retired_at IS NULL) AS held
        FROM white_board_contents c WHERE c.page_key IS NOT NULL`)
        .all() as { id: number; held: number }[];
      for (const { id, held } of counts)
        changed =
          Boolean(
            db
              .prepare(
                "UPDATE white_board_contents SET ref_count=? WHERE id=? AND ref_count IS NOT ?"
              )
              .run(held, id, held).changes
          ) || changed;
      return changed ? tables : [];
    },
  };
}
