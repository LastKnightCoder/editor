import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { EHighlightColor } from "@/types";
import PdfTable from "../pdf";
import EbookTable from "../ebook";
import EbookMetaTable from "../ebook-meta";
import CatalogSearchTable from "../catalog-search";
import { registerEbookIndexJob, cancelEbookIndexJob } from "../../ebook-index-jobs";
import EntityLineageTable from "../entity-lineage";

describe("电子书主进程数据契约（状态机 / 去重 / update_time / 跨表标签 / 标注撤销）", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(schema);
  });
  afterEach(() => db.close());

  const createBook = (tags: string[] = [], chapterCount: number | null = 12) => {
    const book = EbookTable.createEbook(db, {
      format: "epub",
      isLocal: true,
      fileName: "ddia.epub",
      filePath: "/tmp/ddia.epub",
      remoteUrl: "",
      tags,
      chapterCount,
    });
    db.prepare("UPDATE ebooks SET update_time = 1 WHERE id = ?").run(book.id);
    return book.id;
  };

  it("阅读状态机：首次打开进在读，多章书到达末章结尾且进度 >= 96% 才自动进已读，重读与归档均不倒退", () => {
    const id = createBook([], 10);
    expect(EbookTable.getEbookById(db, id)?.readingStatus).toBe("unread");
    expect(EbookTable.recordOpen(db, id)).toBe("reading");
    expect(
      EbookTable.recordProgress(db, {
        id,
        cfi: "epubcfi(/6/4!/4/2)",
        progress: 0.5,
        chapterCount: 10,
      })
    ).toBe("reading");
    expect(
      EbookTable.recordProgress(db, { id, progress: 0.99, chapterCount: 10, atEnd: false })
    ).toBe("reading");
    expect(
      EbookTable.recordProgress(db, {
        id,
        cfi: "epubcfi(/6/20!/4/2)",
        progress: 0.96,
        chapterCount: 10,
        atEnd: true,
      })
    ).toBe("done");
    expect(EbookTable.recordOpen(db, id)).toBe("done");
    expect(
      EbookTable.recordProgress(db, {
        id,
        cfi: "epubcfi(/6/4!/4/2)",
        progress: 0.2,
        chapterCount: 10,
      })
    ).toBe("done");
  });

  it("单章短书进度到达 100% 不自动推进为已读", () => {
    const id = createBook([], 1);
    EbookTable.recordOpen(db, id);
    expect(
      EbookTable.recordProgress(db, {
        id,
        cfi: "epubcfi(/6/2!/4/2)",
        progress: 1,
        chapterCount: 1,
        atEnd: true,
      })
    ).toBe("reading");
  });

  it("元数据、标签、阅读进度写入绝不触碰 update_time（阅读器重载键）", () => {
    const id = createBook(["计算机/系统"]);
    EbookMetaTable.patchMeta(db, {
      id,
      patch: {
        title: "数据密集型应用系统设计",
        author: "Martin Kleppmann",
        publisher: "O'Reilly",
        pubYear: 2017,
        isbn: "9781449373320",
      },
    });
    EbookMetaTable.batchUpdate(db, { ids: [id], addTags: ["必读"], readingStatus: "reading" });
    EbookTable.recordOpen(db, id);
    EbookTable.recordProgress(db, {
      id,
      cfi: "epubcfi(/6/6!/4/2)",
      progress: 0.42,
      chapterCount: 12,
    });
    const book = EbookTable.getEbookById(db, id);
    expect(book?.updateTime).toBe(1);
    expect(book?.title).toBe("数据密集型应用系统设计");
    expect(book?.publisher).toBe("O'Reilly");
    expect(book?.progress).toBeCloseTo(0.42);
  });

  it("跨表层级标签重命名与删除在同一事务内同时更新 pdfs 与 ebooks 且均不动 update_time", () => {
    const pdf = PdfTable.createPdf(db, {
      tags: ["计算机/分布式/共识", "论文"],
      isLocal: true,
      category: "",
      fileName: "raft.pdf",
      filePath: "/tmp/raft.pdf",
      remoteUrl: "",
    });
    db.prepare("UPDATE pdfs SET update_time = 2 WHERE id = ?").run(pdf.id);
    const bookId = createBook(["计算机/分布式/存储", "书单"]);

    const renamed = EbookMetaTable.renameTag(db, { from: "计算机", to: "工程" });
    expect(renamed).toEqual({ affected: 2, affectedPdfs: 1, affectedEbooks: 1 });
    expect(PdfTable.getPdfById(db, pdf.id).tags).toEqual(["工程/分布式/共识", "论文"]);
    expect(EbookTable.getEbookById(db, bookId)?.tags).toEqual(["工程/分布式/存储", "书单"]);
    expect(PdfTable.getPdfById(db, pdf.id).updateTime).toBe(2);
    expect(EbookTable.getEbookById(db, bookId)?.updateTime).toBe(1);

    const deleted = EbookMetaTable.deleteTag(db, { tag: "工程" });
    expect(deleted).toEqual({ affected: 2, affectedPdfs: 1, affectedEbooks: 1 });
    expect(PdfTable.getPdfById(db, pdf.id).tags).toEqual(["论文"]);
    expect(EbookTable.getEbookById(db, bookId)?.tags).toEqual(["书单"]);
  });

  it("SHA-256 去重导入同一本书时合并标签并保留已有书目信息", async () => {
    const first = await EbookTable.importEbook(db, {
      format: "epub",
      isLocal: true,
      fileName: "book-a.epub",
      filePath: "/nonexistent/a.epub",
      remoteUrl: "",
      title: "原始书名",
      tags: ["标签A"],
      contentHash: "hash-dup-1",
    });
    const second = await EbookTable.importEbook(db, {
      format: "epub",
      isLocal: true,
      fileName: "book-b.epub",
      filePath: "/nonexistent/b.epub",
      remoteUrl: "",
      title: "新书名不应覆盖",
      tags: ["标签B"],
      contentHash: "hash-dup-1",
    });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.book.id).toBe(first.book.id);
    expect(second.book.title).toBe("原始书名");
    expect(second.book.tags).toEqual(["标签A", "标签B"]);
  });

  it("标注删除后撤销支持带原 ID 恢复，防引用与谱系断链", () => {
    const bookId = createBook();
    const created = EbookTable.addAnnotation(db, {
      bookId,
      cfi: "epubcfi(/6/4!/4/2/1:0,/4/2/1:12)",
      spineIndex: 1,
      chapterTitle: "第一章",
      progress: 0.15,
      quoteText: "可靠性、可扩展性与可维护性",
      quoteContext: { prefix: "三个核心目标：", suffix: "是现代系统的基石" },
      color: EHighlightColor.Yellow,
      style: "highlight",
      notes: [],
    });
    EbookTable.removeAnnotation(db, created.id);
    expect(EbookTable.getAnnotations(db, bookId)).toHaveLength(0);

    const restored = EbookTable.addAnnotation(db, {
      id: created.id,
      bookId,
      cfi: created.cfi,
      spineIndex: created.spineIndex,
      chapterTitle: created.chapterTitle,
      progress: created.progress,
      quoteText: created.quoteText,
      quoteContext: created.quoteContext,
      color: created.color,
      style: created.style,
      notes: created.notes,
    });
    expect(restored.id).toBe(created.id);
    expect(restored.quoteContext).toEqual({
      prefix: "三个核心目标：",
      suffix: "是现代系统的基石",
    });
  });

  it("listRelated 聚合关联文章与谱系，删书时级联清理标注、书签与谱系", () => {
    const bookId = createBook();
    const now = Date.now();
    const contentId = Number(
      db
        .prepare(
          "INSERT INTO contents (content, count, create_time, update_time) VALUES (?, ?, ?, ?)"
        )
        .run("[]", 0, now, now).lastInsertRowid
    );
    const articleId = Number(
      db
        .prepare(
          "INSERT INTO articles (create_time, update_time, title, author, content_id, tags, links, banner_bg, is_top, is_delete) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)"
        )
        .run(now, now, "读后感", "", contentId, "[]", "[]", "").lastInsertRowid
    );
    EntityLineageTable.record(db, {
      src: { kind: "ebook", id: bookId },
      dst: { kind: "article", id: articleId },
      relation: "derived",
    });

    const related = EbookTable.listRelated(db, bookId);
    expect(related.documents).toHaveLength(1);
    expect(related.documents[0]).toMatchObject({ kind: "article", id: articleId, title: "读后感" });

    EbookTable.addBookmark(db, {
      bookId,
      cfi: "epubcfi(/6/4!/4/2)",
      spineIndex: 0,
      chapterTitle: "序言",
      excerpt: "",
      progress: 0.05,
    });
    EbookTable.removeEbook(db, bookId);
    expect(EbookTable.getEbookById(db, bookId)).toBeNull();
    expect(EbookTable.getBookmarks(db, bookId)).toHaveLength(0);
    expect(EbookTable.listRelated(db, bookId).documents).toHaveLength(0);
  });

  it("全局检索同时命中电子书书目与标注摘录并透传 annotationId", () => {
    const bookId = createBook(["分布式"]);
    EbookMetaTable.patchMeta(db, {
      id: bookId,
      patch: { title: "数据密集型应用系统设计", author: "Martin Kleppmann" },
    });
    const ann = EbookTable.addAnnotation(db, {
      bookId,
      cfi: "epubcfi(/6/6!/4/2/1:0,/4/2/1:18)",
      spineIndex: 2,
      chapterTitle: "第 2 章 数据模型",
      progress: 0.25,
      quoteText: "声明式查询语言隐藏了存储引擎的实现细节",
      quoteContext: { prefix: "", suffix: "" },
      color: EHighlightColor.Blue,
      style: "highlight",
      notes: [],
    });

    const bookHits = CatalogSearchTable.search(db, {
      keyword: "Kleppmann",
      types: ["ebook"],
      limit: 10,
    });
    expect(bookHits).toHaveLength(1);
    expect(bookHits[0]).toMatchObject({
      type: "ebook",
      id: bookId,
      title: "数据密集型应用系统设计",
    });
    expect(bookHits[0].annotationId).toBeUndefined();

    const annHits = CatalogSearchTable.search(db, {
      keyword: "声明式查询语言",
      types: ["ebook"],
      limit: 10,
    });
    expect(annHits).toHaveLength(1);
    expect(annHits[0]).toMatchObject({
      type: "ebook",
      id: bookId,
      annotationId: ann.id,
      title: "数据密集型应用系统设计",
    });
  });

  it("TXT 电子书持久化 parse_options，事后调整分章规则会更新 parse_options 并推进 update_time 触发重载", () => {
    const book = EbookTable.createEbook(db, {
      format: "txt",
      isLocal: true,
      fileName: "diary.txt",
      filePath: "/tmp/diary.txt",
      remoteUrl: "",
      parseOptions: {
        txt: {
          version: 1,
          encoding: "auto",
          chapterPattern: "^\\s*【\\d{4}年】.*$",
          maxHeadingLength: 48,
          maxChapterChars: 20000,
          skipLeadingToc: true,
          ruleLabel: "AI · 按年份分章",
        },
      },
      chapterCount: 6,
    });
    db.prepare("UPDATE ebooks SET update_time = 10 WHERE id = ?").run(book.id);

    const loaded = EbookTable.getEbookById(db, book.id);
    expect(loaded?.format).toBe("txt");
    expect(loaded?.parseOptions?.txt?.chapterPattern).toBe("^\\s*【\\d{4}年】.*$");
    expect(loaded?.parseOptions?.txt?.skipLeadingToc).toBe(true);

    const updated = EbookTable.updateParseOptions(db, {
      id: book.id,
      parseOptions: {
        txt: {
          version: 1,
          encoding: "gb18030",
          chapterPattern: "",
          maxHeadingLength: 48,
          maxChapterChars: 12000,
          skipLeadingToc: false,
          ruleLabel: "仅按字数",
        },
      },
      chapterCount: 15,
    });
    expect(updated.updateTime).toBeGreaterThan(10);
    expect(updated.chapterCount).toBe(15);
    expect(updated.parseOptions?.txt?.encoding).toBe("gb18030");
    expect(updated.parseOptions?.txt?.chapterPattern).toBe("");
  });
  it("重分章原子迁移定位、保留引文和批注，并拒绝旧版本进度覆盖", () => {
    const id = createBook();
    const ann = EbookTable.addAnnotation(db, {
      bookId: id,
      cfi: "old",
      spineIndex: 3,
      chapterTitle: "旧章",
      progress: 0.5,
      quoteText: "保留引文",
      quoteContext: { prefix: "前文" },
      color: EHighlightColor.Yellow,
      style: "highlight",
      notes: [],
    });
    const bookmark = EbookTable.addBookmark(db, {
      bookId: id,
      cfi: "old-bookmark",
      spineIndex: 3,
      chapterTitle: "旧章",
      excerpt: "保留书签摘录",
      progress: 0.5,
    });
    const controller = new AbortController();
    const release = registerEbookIndexJob(db.name, id, controller);
    const patch = {
      id: ann.id,
      expectedUpdateTime: ann.updateTime,
      cfi: "epubcfi(/6/2)",
      spineIndex: 0,
      chapterTitle: "新章",
      progress: 0.25,
    };
    const updated = EbookTable.updateParseOptions(db, {
      id,
      expectedUpdateTime: 1,
      parseOptions: null,
      chapterCount: 1,
      anchors: {
        annotations: [patch],
        bookmarks: [{ ...patch, id: bookmark.id, expectedUpdateTime: bookmark.updateTime }],
        lastCfi: patch.cfi,
        lastChapterTitle: patch.chapterTitle,
        progress: patch.progress,
      },
    });
    release();
    expect(controller.signal.aborted).toBe(true);
    expect(EbookTable.getAnnotations(db, id)[0]).toMatchObject({
      spineIndex: 0,
      cfi: patch.cfi,
      quoteText: ann.quoteText,
      quoteContext: ann.quoteContext,
      notes: ann.notes,
    });
    expect(EbookTable.getBookmarks(db, id)[0]).toMatchObject({
      spineIndex: 0,
      cfi: patch.cfi,
      excerpt: bookmark.excerpt,
    });
    expect(() =>
      EbookTable.recordProgress(db, {
        id,
        sourceUpdateTime: 1,
        cfi: "old",
        progress: 0.8,
        chapterCount: 12,
      })
    ).toThrow("旧阅读进度");
    expect(EbookTable.getEbookById(db, id)).toMatchObject({
      lastCfi: patch.cfi,
      chapterCount: 1,
      updateTime: updated.updateTime,
    });
  });

  it("迁移期间书签或标注变化时整个重分章事务回滚", () => {
    const id = createBook();
    const ann = EbookTable.addAnnotation(db, {
      bookId: id,
      cfi: "old",
      spineIndex: 3,
      chapterTitle: "旧章",
      progress: 0.5,
      quoteText: "原文",
      quoteContext: {},
      color: EHighlightColor.Yellow,
      style: "highlight",
      notes: [],
    });
    const bookmark = EbookTable.addBookmark(db, {
      bookId: id,
      cfi: "old-bookmark",
      spineIndex: 3,
      chapterTitle: "旧章",
      excerpt: "原文",
      progress: 0.5,
    });
    const patch = {
      id: ann.id,
      expectedUpdateTime: ann.updateTime,
      cfi: "new",
      spineIndex: 0,
      chapterTitle: "新章",
      progress: 0,
    };
    expect(() =>
      EbookTable.updateParseOptions(db, {
        id,
        expectedUpdateTime: 1,
        parseOptions: null,
        chapterCount: 1,
        anchors: {
          annotations: [patch],
          bookmarks: [{ ...patch, id: bookmark.id, expectedUpdateTime: bookmark.updateTime - 1 }],
          lastCfi: "new",
          lastChapterTitle: "新章",
          progress: 0,
        },
      })
    ).toThrow("标注或书签已变化");
    expect(EbookTable.getAnnotations(db, id)[0].cfi).toBe("old");
    expect(EbookTable.getBookmarks(db, id)[0].cfi).toBe("old-bookmark");
    expect(EbookTable.getEbookById(db, id)?.updateTime).toBe(1);
    expect(() =>
      EbookTable.updateParseOptions(db, { id, expectedUpdateTime: 0, parseOptions: null })
    ).toThrow("电子书已变化");
    expect(() => EbookTable.updateParseOptions(db, { id, parseOptions: null })).toThrow("同时迁移");
  });

  it("旧索引任务的收尾不会解除新任务的取消登记", () => {
    const old = new AbortController();
    const current = new AbortController();
    const releaseOld = registerEbookIndexJob(db.name, 7, old);
    const releaseCurrent = registerEbookIndexJob(db.name, 7, current);
    expect(old.signal.aborted).toBe(true);
    releaseOld();
    cancelEbookIndexJob(db.name, 7);
    expect(current.signal.aborted).toBe(true);
    releaseCurrent();
  });
});
