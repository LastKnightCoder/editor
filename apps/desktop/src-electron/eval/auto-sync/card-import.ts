import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { getNextTaskEntityId } from "../../main/modules/tables/module-entity-id";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { type ContentDocumentWrite } from "@tau/database-replication/main/content-document";
import CardTable from "../../main/modules/tables/card";
import { getContentLength } from "@/utils/helper";
import { assertContentNodes } from "@tau/plugins/content-input";

export interface CardPacket {
  sourceId: string;
  entityId: string;
  document: ContentDocumentWrite;
  tags: string[];
}

/** 仅用于实验的创建导入；产品尚无保留远端身份的领域导入入口。 */
export function importCard(
  db: Database.Database,
  operationId: string,
  packet: CardPacket,
  interrupt = false
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS spike_import_receipts (operation_id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, card_id INTEGER NOT NULL)"
  );
  const payloadHash = createHash("sha256").update(JSON.stringify(packet)).digest("hex");
  return db.transaction(() => {
    if (ContentIdentityTable.library(db)?.sourceId !== packet.sourceId)
      throw new Error("SOURCE_CONFLICT");
    const receipt = db
      .prepare("SELECT payload_hash,card_id FROM spike_import_receipts WHERE operation_id=?")
      .get(operationId) as { payload_hash: string; card_id: number } | undefined;
    if (receipt) {
      if (receipt.payload_hash !== payloadHash) throw new Error("OPERATION_CONFLICT");
      if (!CardTable.getCardById(db, receipt.card_id)) throw new Error("OBJECT_RETIRED");
      return receipt.card_id;
    }
    const mapping = db
      .prepare(
        "SELECT local_id,retired_at FROM entity_identities WHERE entity_kind='card' AND entity_id=?"
      )
      .get(packet.entityId) as { local_id: number; retired_at: number | null } | undefined;
    if (mapping && mapping.retired_at !== null) throw new Error("OBJECT_RETIRED");
    let cardId: number;
    if (mapping) {
      const owner = CardTable.getCardById(db, mapping.local_id);
      const content = owner && ContentDocumentTable.read(db, owner.contentId);
      if (!content || content.documentId !== packet.document.documentId)
        throw new Error("OWNER_CONFLICT");
      cardId = mapping.local_id;
    } else {
      const existing = db
        .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
        .get(packet.document.documentId) as { content_id: number } | undefined;
      let contentId = existing?.content_id;
      if (contentId === undefined) {
        contentId = getNextTaskEntityId(db, "contents");
        const now = Date.now();
        db.prepare(
          "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES (?,?,?,'[]',0,0)"
        ).run(contentId, now, now);
        const nodes = packet.document.content;
        assertContentNodes(nodes);
        ContentDocumentTable.commit(db, contentId, packet.document, {
          installDocument: true,
          count: getContentLength(nodes),
        });
      }
      const card = CardTable.buildCardFromContent(db, contentId, { tags: packet.tags });
      cardId = card.id;
      if (interrupt) throw new Error("INTERRUPTED_BEFORE_RECEIPT");
      db.prepare(
        "INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at) VALUES ('card',?,?,?)"
      ).run(packet.entityId, card.id, card.create_time);
    }
    db.prepare("INSERT INTO spike_import_receipts VALUES (?,?,?)").run(
      operationId,
      payloadHash,
      cardId
    );
    return cardId;
  })();
}
