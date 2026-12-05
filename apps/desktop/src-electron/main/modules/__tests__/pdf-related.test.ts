import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));

vi.mock("../pdf-index-db", () => ({
  default: { deleteDatabase: vi.fn() },
}));

import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import PdfTable from "../tables/pdf";
import EntityLineageTable from "../tables/entity-lineage";
import ChatSessionTable from "../tables/chat-session";

let nativeAvailable = true;
try {
  const probe = new Database(":memory:");
  probe.close();
} catch {
  nativeAvailable = false;
}

describe.skipIf(!nativeAvailable)("PdfTable.listRelated", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(MAIN_SCHEMA_SQL);
  });

  afterEach(() => {
    db.close();
  });

  it("空库返回空关联，非法端点不强转为同号实体", () => {
    expect(PdfTable.listRelated(db, 1)).toEqual({ chats: [], documents: [], whiteboards: [] });
    db.prepare(
      "INSERT INTO white_boards(id,create_time,update_time,tags,title,description,snapshot) VALUES(7,1,1,'[]','无关白板','','')"
    ).run();
    db.prepare(
      "INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('pdf','1','whiteboard','7invalid','derived',1)"
    ).run();
    expect(PdfTable.listRelated(db, 1).whiteboards).toEqual([]);
    db.prepare(
      "INSERT INTO pdf_annotations(id,create_time,update_time,pdf_id,page_num,annotation_payload,notes) VALUES(7,1,1,1,1,'{}','[]')"
    ).run();
    db.prepare(
      "INSERT INTO cards(id,create_time,update_time,tags,is_top) VALUES(9,1,1,'[]',0)"
    ).run();
    db.prepare(
      "INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('pdf-annotation','7invalid','card','9','excerpt_of',1)"
    ).run();
    expect(PdfTable.listRelated(db, 1).documents).toEqual([]);
    const dirtyDocumentLink = db.prepare(
      "INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('pdf','1','card',?,'derived',1)"
    );
    for (const id of ["9invalid", "9.0", " 9", "0x9"]) dirtyDocumentLink.run(id);
    expect(PdfTable.listRelated(db, 1).documents).toEqual([]);
  });

  it("拆块正文的关联卡片保留当前标题，已删除端点被忽略", () => {
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(7,1,1,NULL,4,1)"
    ).run();
    db.prepare(
      "INSERT INTO content_document_blocks(content_id,block_id,position,content,count) VALUES(7,'first',0,?,4)"
    ).run(
      JSON.stringify({ type: "paragraph", children: [{ type: "formatted", text: "实际笔记标题" }] })
    );
    db.prepare(
      "INSERT INTO cards(id,create_time,update_time,tags,content_id,is_top) VALUES(9,1,1,'[]',7,0)"
    ).run();
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: 1 },
      dst: { kind: "card", id: 9 },
      relation: "derived",
    });
    expect(PdfTable.listRelated(db, 1).documents).toMatchObject([
      { kind: "card", id: 9, title: "实际笔记标题" },
    ]);
    db.prepare("DELETE FROM cards WHERE id=9").run();
    expect(PdfTable.listRelated(db, 1).documents).toEqual([]);
  });

  it("聚合关联对话、文档（含标注转卡片去重与软删过滤）与白板，并按更新时间倒序", () => {
    const pdf1 = PdfTable.createPdf(db, {
      tags: [],
      isLocal: true,
      category: "default",
      fileName: "attention.pdf",
      filePath: "/tmp/attention.pdf",
      remoteUrl: "",
    });
    const pdf2 = PdfTable.createPdf(db, {
      tags: [],
      isLocal: true,
      category: "default",
      fileName: "other.pdf",
      filePath: "/tmp/other.pdf",
      remoteUrl: "",
    });

    // 1. 关联对话
    ChatSessionTable.create(db, {
      id: "chat-old",
      scope: "main-chat",
      sessionFile: "old.jsonl",
      title: "初读讨论",
      createTime: 100,
      updateTime: 100,
    });
    ChatSessionTable.create(db, {
      id: "chat-new",
      scope: "main-chat",
      sessionFile: "new.jsonl",
      title: "公式推演",
      createTime: 200,
      updateTime: 300,
    });
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "chat-session", id: "chat-old" },
      relation: "discussed_in",
    });
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "chat-session", id: "chat-new" },
      relation: "discussed_in",
    });

    // 2. 卡片（同时挂在 pdf->derived 和 pdf-annotation->excerpt_of，验证去重）
    const contentId = Number(
      db
        .prepare(
          `INSERT INTO contents (create_time, update_time, content, count, ref_count)
           VALUES (1, 1, ?, 10, 1)`
        )
        .run(
          JSON.stringify([{ type: "paragraph", children: [{ text: "Scaled Dot-Product 随记" }] }])
        ).lastInsertRowid
    );
    const cardId = Number(
      db
        .prepare(
          `INSERT INTO cards (create_time, update_time, tags, content_id, is_top)
           VALUES (100, 400, '[]', ?, 0)`
        )
        .run(contentId).lastInsertRowid
    );
    const ann = PdfTable.addPdfAnnotation(db, {
      pdfId: pdf1.id,
      annotation: {
        id: "a1",
        pageIndex: 0,
        type: "highlight",
        rect: { origin: { x: 0, y: 0 }, size: { width: 10, height: 10 } },
      } as never,
      notes: [],
    });
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "card", id: cardId },
      relation: "derived",
    });
    EntityLineageTable.record(db, {
      src: { kind: "pdf-annotation", id: ann.id },
      dst: { kind: "card", id: cardId },
      relation: "excerpt_of",
    });

    // 3. 正常文章 + 已软删文章（应被过滤）
    const activeArticleId = Number(
      db
        .prepare(
          `INSERT INTO articles (title, author, create_time, update_time, tags, links, is_delete, content_id)
           VALUES ('论文精读总结', '', 100, 500, '[]', '[]', 0, NULL)`
        )
        .run().lastInsertRowid
    );
    const deletedArticleId = Number(
      db
        .prepare(
          `INSERT INTO articles (title, author, create_time, update_time, tags, links, is_delete, content_id)
           VALUES ('已删草稿', '', 100, 600, '[]', '[]', 1, NULL)`
        )
        .run().lastInsertRowid
    );
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "article", id: activeArticleId },
      relation: "derived",
    });
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "article", id: deletedArticleId },
      relation: "derived",
    });

    // 4. 项目文档
    const projItemId = Number(
      db
        .prepare(
          `INSERT INTO project_item (create_time, update_time, title, project_item_type)
           VALUES (100, 350, '项目调研章节', 'document')`
        )
        .run().lastInsertRowid
    );
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "project-item", id: projItemId },
      relation: "derived",
    });

    // 5. 白板（含另一份 PDF 的白板，确保不串文档）
    const wb1 = Number(
      db
        .prepare(
          `INSERT INTO white_boards (create_time, update_time, tags, title, description, snapshot)
           VALUES (100, 700, '[]', 'Transformer 架构梳理', '', '')`
        )
        .run().lastInsertRowid
    );
    const wbOther = Number(
      db
        .prepare(
          `INSERT INTO white_boards (create_time, update_time, tags, title, description, snapshot)
           VALUES (100, 800, '[]', '无关白板', '', '')`
        )
        .run().lastInsertRowid
    );
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf1.id },
      dst: { kind: "whiteboard", id: wb1 },
      relation: "derived",
    });
    EntityLineageTable.record(db, {
      src: { kind: "pdf", id: pdf2.id },
      dst: { kind: "whiteboard", id: wbOther },
      relation: "derived",
    });

    const related = PdfTable.listRelated(db, pdf1.id);

    expect(related.chats.map(c => c.id)).toEqual(["chat-new", "chat-old"]);
    expect(related.documents).toEqual([
      { kind: "article", id: activeArticleId, title: "论文精读总结", updateTime: 500 },
      { kind: "card", id: cardId, title: "Scaled Dot-Product 随记", updateTime: 400 },
      { kind: "project-item", id: projItemId, title: "项目调研章节", updateTime: 350 },
    ]);
    expect(related.whiteboards).toEqual([
      { id: wb1, title: "Transformer 架构梳理", updateTime: 700 },
    ]);
  });
});
