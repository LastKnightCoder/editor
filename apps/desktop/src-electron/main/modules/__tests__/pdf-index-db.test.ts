import Database from "better-sqlite3";
import { loadSqliteVecExtension } from "../../utils/sqlite-vec-loader";
import { describe, expect, it, vi } from "vitest";
import pdfIndexDBManager from "../pdf-index-db";

describe("PdfIndexDBManager", () => {
  it("cleanTables 清理 PDF 索引废弃表", () => {
    const exec = vi.fn();
    const db = { exec };

    (
      pdfIndexDBManager as unknown as {
        cleanTables: (database: { exec: (sql: string) => void }) => void;
      }
    ).cleanTables(db);

    const sql = exec.mock.calls.map(call => call[0]).join("\n");
    expect(sql).toContain("DROP TABLE IF EXISTS pdf_section_summaries");
    expect(sql).toContain("DROP TABLE IF EXISTS pdf_document_summary");
    expect(sql).toContain("DROP TABLE IF EXISTS pdf_section_fts");
    expect(sql).toContain("DROP TABLE IF EXISTS pdf_section_vec");
  });
});

it("没有内置目录时读取已索引的章节树，有原生目录时仍优先返回原生目录", () => {
  const db = new Database(":memory:");
  loadSqliteVecExtension(db);
  const connection = vi.spyOn(pdfIndexDBManager, "getDatabase").mockReturnValue(db);
  const index = {
    fingerprint: "fixture",
    pageCount: 3,
    pages: [],
    chunks: [],
    outline: [],
    sections: [
      {
        id: "chapter",
        parentId: null,
        title: "Introduction",
        level: 1,
        startPage: 1,
        endPage: 3,
        orderIndex: 0,
        pathTitles: ["Introduction"],
        source: "inferred" as const,
      },
      {
        id: "section",
        parentId: "chapter",
        title: "Scope",
        level: 2,
        startPage: 2,
        endPage: 3,
        orderIndex: 0,
        pathTitles: ["Introduction", "Scope"],
        source: "inferred" as const,
      },
    ],
  };
  try {
    pdfIndexDBManager.persistIndex("outline-contract.db", 1, index);
    expect(pdfIndexDBManager.getOutline("outline-contract.db", 1)).toMatchObject([
      {
        id: "chapter",
        title: "Introduction",
        pageNumber: 1,
        children: [{ id: "section", title: "Scope", pageNumber: 2, children: [] }],
      },
    ]);
    const native = [
      { id: "native", title: "Embedded", pageNumber: 3, orderIndex: 0, children: [] },
    ];
    pdfIndexDBManager.persistIndex("outline-contract.db", 1, { ...index, outline: native });
    expect(
      pdfIndexDBManager.getOutline("outline-contract.db", 1).map(node => ({
        id: node.id,
        title: node.title,
        pageNumber: node.pageNumber,
        orderIndex: node.orderIndex,
        children: node.children,
      }))
    ).toEqual(native);
  } finally {
    connection.mockRestore();
    db.close();
  }
});
