import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import PdfTable from "../pdf";
import PdfMetaTable from "../pdf-meta";

describe("PDF 阅读状态与元数据写入", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
  });
  afterEach(() => db.close());

  const create = (tags: string[] = [], pageCount: number | null = 10) => {
    const pdf = PdfTable.createPdf(db, {
      tags,
      isLocal: true,
      category: "",
      fileName: "lec04.pdf",
      filePath: "/tmp/lec04.pdf",
      remoteUrl: "",
    });
    db.prepare("UPDATE pdfs SET page_count = ?, update_time = 1 WHERE id = ?").run(
      pageCount,
      pdf.id
    );
    return pdf.id;
  };
  const row = (id: number) => PdfTable.getPdfById(db, id);

  it("首次打开进入在读，翻到末页推进已读，之后重读不倒退", () => {
    const id = create();
    expect(row(id).readingStatus).toBe("unread");
    expect(PdfTable.recordOpen(db, id)).toBe("reading");
    expect(PdfTable.recordPage(db, id, 9)).toBe("reading");
    expect(PdfTable.recordPage(db, id, 10)).toBe("done");
    expect(PdfTable.recordOpen(db, id)).toBe("done");
    expect(PdfTable.recordPage(db, id, 3)).toBe("done");
  });

  it("单页文件打开即在末页，不自动标已读", () => {
    const id = create([], 1);
    PdfTable.recordOpen(db, id);
    expect(PdfTable.recordPage(db, id, 1)).toBe("reading");
  });

  it("归档的文件重新打开、翻到末页都保持归档", () => {
    const id = create();
    PdfMetaTable.batchUpdate(db, { ids: [id], readingStatus: "archived" });
    expect(PdfTable.recordOpen(db, id)).toBe("archived");
    expect(PdfTable.recordPage(db, id, 10)).toBe("archived");
  });

  it("取消归档按阅读记录回落：没打开过回待读，读到末页回已读，否则回在读", () => {
    const never = create();
    const finished = create();
    const midway = create();
    db.prepare("UPDATE pdfs SET last_open_time = 1, last_page = 10 WHERE id = ?").run(finished);
    db.prepare("UPDATE pdfs SET last_open_time = 1, last_page = 4 WHERE id = ?").run(midway);
    const ids = [never, finished, midway];
    PdfMetaTable.batchUpdate(db, { ids, readingStatus: "archived" });
    PdfMetaTable.batchUpdate(db, { ids, readingStatus: "unarchive" });
    expect(ids.map(id => row(id).readingStatus)).toEqual(["unread", "done", "reading"]);
  });

  // 阅读器与 AI 索引以 updateTime 作为文件重载键：整理操作改了它会让保活中的阅读器重新解码整份 PDF
  it("元数据、批量、标签树与阅读记录写入都不改 update_time", () => {
    const id = create(["课程/机器学习"]);
    PdfMetaTable.patchMeta(db, {
      id,
      patch: { title: "反向传播", author: "Ng", pubYear: 2024, readingStatus: "done" },
    });
    PdfMetaTable.batchUpdate(db, { ids: [id], addTags: ["论文"], readingStatus: "reading" });
    PdfMetaTable.renameTag(db, { from: "课程", to: "学期" });
    PdfMetaTable.deleteTag(db, { tag: "论文" });
    PdfTable.recordOpen(db, id);
    PdfTable.recordPage(db, id, 10);
    expect(row(id).updateTime).toBe(1);
    expect(row(id)).toMatchObject({ title: "反向传播", pubYear: 2024, tags: ["学期/机器学习"] });
  });

  it("标签改名连带子标签并与已有标签合并，删除父标签摘掉整棵子树", () => {
    const a = create(["课程/机器学习/讲义", "学期/机器学习/讲义"]);
    const b = create(["课程/操作系统", "教材"]);
    expect(PdfMetaTable.renameTag(db, { from: "课程", to: "学期" }).affected).toBe(2);
    expect(row(a).tags).toEqual(["学期/机器学习/讲义"]);
    expect(row(b).tags).toEqual(["学期/操作系统", "教材"]);
    PdfMetaTable.deleteTag(db, { tag: "学期" });
    expect(row(a).tags).toEqual([]);
    expect(row(b).tags).toEqual(["教材"]);
  });

  it("批量移除只摘勾掉的那一枚标签，不连带子标签；已删除的 id 计入跳过", () => {
    const id = create(["论文", "论文/RAG"]);
    const result = PdfMetaTable.batchUpdate(db, { ids: [id, 999], removeTags: ["论文"] });
    expect(result).toEqual({ updatedIds: [id], skippedIds: [999] });
    expect(row(id).tags).toEqual(["论文/RAG"]);
  });

  it("补丁里写入的标签按层级规范化去重", () => {
    const id = create();
    PdfMetaTable.patchMeta(db, {
      id,
      patch: { tags: [" 课程 // 机器学习/ ", "课程/机器学习", ""] },
    });
    expect(row(id).tags).toEqual(["课程/机器学习"]);
  });

  it("两个导入请求使用同一内容哈希时只创建一条记录并合并标签，保留已有元数据", () => {
    const input = {
      tags: ["课程/讲义"],
      isLocal: true,
      category: "",
      fileName: "first.pdf",
      filePath: "/tmp/first.pdf",
      remoteUrl: "",
      contentHash: "same-content",
      title: "原始标题",
    };
    const first = PdfTable.importPdf(db, input);
    PdfMetaTable.patchMeta(db, {
      id: first.pdf.id,
      patch: { title: "手动标题", readingStatus: "done" },
    });
    const second = PdfTable.importPdf(db, {
      ...input,
      filePath: "/tmp/second.pdf",
      tags: ["论文"],
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(PdfTable.getPdfList(db).map(pdf => pdf.id)).toEqual([first.pdf.id]);
    expect(second.pdf).toMatchObject({
      id: first.pdf.id,
      tags: ["课程/讲义", "论文"],
      title: "手动标题",
      readingStatus: "done",
      filePath: "/tmp/first.pdf",
      updateTime: first.pdf.updateTime,
    });
  });

  it("重复导入的标签合并失败时整体回滚，已有记录保持原样", () => {
    const input = {
      tags: ["课程"],
      isLocal: true,
      category: "",
      fileName: "paper.pdf",
      filePath: "/tmp/paper.pdf",
      remoteUrl: "",
      contentHash: "same-content",
    };
    const first = PdfTable.importPdf(db, input);
    db.exec(
      "CREATE TRIGGER reject_pdf_update BEFORE UPDATE ON pdfs BEGIN SELECT RAISE(ABORT, 'fixture failure'); END"
    );
    expect(() => PdfTable.importPdf(db, { ...input, tags: ["论文"] })).toThrow("fixture failure");
    expect(PdfTable.getPdfList(db)).toEqual([first.pdf]);
  });
});
