import { createI18nRuntime, createLocaleStore, defineI18n } from "@tau/i18n";
import { createPdfFormatting } from "../format";
import zhCN from "../locales/zh-CN.json";
import { describe, expect, it } from "vitest";
import type { PdfIndexStatus, PdfLibraryItem } from "@/types";
import {
  buildPdfTagTree,
  fileNameFromUrl,
  findIdentifierInText,
  folderImportTag,
  formatBibtex,
  matchQuery,
  matchSource,
  matchStatus,
  matchTag,
  parseBibtex,
  pdfTitle,
  recentEntries,
  sanitizePdfMetadata,
  sortEntries,
  toEntry,
} from "../model";

const formatting = createPdfFormatting(
  "zh-CN",
  createI18nRuntime({ localeSource: createLocaleStore("zh-CN") }).get(
    defineI18n({ fallbackLocale: "zh-CN", resources: { "zh-CN": zhCN } })
  ).t
);
const formatDay = formatting.day;

const item = (patch: Partial<PdfLibraryItem> & { id: number }): PdfLibraryItem => ({
  createTime: 1_000,
  updateTime: 1_000,
  tags: [],
  isLocal: true,
  category: "",
  fileName: `file-${patch.id}.pdf`,
  filePath: `/tmp/file-${patch.id}.pdf`,
  remoteUrl: "",
  pageCount: null,
  lastOpenTime: null,
  lastPage: null,
  annotationCount: 0,
  thumbnailPath: null,
  thumbnailVersion: null,
  fileMissing: false,
  ...patch,
});

const status = (pdfId: number, state: PdfIndexStatus["state"], pageCount = 0): PdfIndexStatus => ({
  pdfId,
  state,
  pageCount,
  updatedAt: null,
});

describe("pdfTitle", () => {
  it("去掉 .pdf 后缀（大小写不敏感），空名兜底", () => {
    expect(pdfTitle("Attention.PDF")).toBe("Attention");
    expect(pdfTitle("报告.v2.pdf")).toBe("报告.v2");
    expect(pdfTitle("")).toBe("未命名 PDF");
  });
});

describe("toEntry", () => {
  it("没有索引库 = 未索引；pending 与 building 都算索引中", () => {
    expect(toEntry(item({ id: 1 })).index).toBe("none");
    expect(toEntry(item({ id: 1 }), status(1, "pending")).index).toBe("building");
    expect(toEntry(item({ id: 1 }), status(1, "building")).index).toBe("building");
    expect(toEntry(item({ id: 1 }), status(1, "ready")).index).toBe("ready");
    expect(toEntry(item({ id: 1 }), status(1, "failed")).index).toBe("failed");
  });

  it("页数优先取行上记录，缺失时回落索引里的页数", () => {
    expect(toEntry(item({ id: 1, pageCount: 12 }), status(1, "ready", 99)).pageCount).toBe(12);
    expect(toEntry(item({ id: 1 }), status(1, "ready", 99)).pageCount).toBe(99);
    expect(toEntry(item({ id: 1 })).pageCount).toBeNull();
  });
});

describe("筛选", () => {
  const local = toEntry(item({ id: 1, fileName: "Deep Learning.pdf" }));
  const remote = toEntry(item({ id: 2, isLocal: false, fileName: "raft.pdf" }));

  it("来源", () => {
    expect([local, remote].filter(e => matchSource(e, "all"))).toHaveLength(2);
    expect([local, remote].filter(e => matchSource(e, "local"))).toEqual([local]);
    expect([local, remote].filter(e => matchSource(e, "remote"))).toEqual([remote]);
  });

  it("标签选中父级时命中子标签，但不误中同前缀的兄弟标签", () => {
    const e = toEntry(item({ id: 3, tags: ["课程/机器学习"] }));
    expect(matchTag(e, "课程")).toBe(true);
    expect(matchTag(e, "课程/机器")).toBe(false);
    expect(matchTag(e, null)).toBe(true);
  });

  it("「全部」默认不含已归档，「未整理」是没标签且未归档", () => {
    const archived = toEntry(item({ id: 5, readingStatus: "archived" }));
    const tagged = toEntry(item({ id: 6, tags: ["论文"] }));
    expect(matchStatus(archived, "all")).toBe(false);
    expect(matchStatus(archived, "all", true)).toBe(true);
    expect(matchStatus(archived, "unsorted")).toBe(false);
    expect(matchStatus(tagged, "unsorted")).toBe(false);
    expect(matchStatus(local, "unsorted")).toBe(true);
  });

  it("搜索按文件名、不分大小写，空白视为不筛", () => {
    expect(matchQuery(local, "deep")).toBe(true);
    expect(matchQuery(local, "raft")).toBe(false);
    expect(matchQuery(local, "  ")).toBe(true);
  });
});

describe("sortEntries / recentEntries", () => {
  const a = toEntry(item({ id: 1, fileName: "b.pdf", createTime: 3, lastOpenTime: 10 }));
  const b = toEntry(item({ id: 2, fileName: "a10.pdf", createTime: 2, annotationCount: 5 }));
  const c = toEntry(item({ id: 3, fileName: "a9.pdf", createTime: 1, lastOpenTime: 20 }));
  const ids = (list: { id: number }[]) => list.map(e => e.id);

  it("最近打开：打开过的在前，从未打开的按添加时间排在后", () => {
    expect(ids(sortEntries([a, b, c], "opened"))).toEqual([3, 1, 2]);
  });

  it("名称按自然序（a9 在 a10 前）", () => {
    expect(ids(sortEntries([a, b, c], "name"))).toEqual([3, 2, 1]);
  });

  it("添加时间 / 标注数降序", () => {
    expect(ids(sortEntries([c, b, a], "added"))).toEqual([1, 2, 3]);
    expect(ids(sortEntries([a, b, c], "annotations"))[0]).toBe(2);
  });

  it("续读行只要打开过且文件还在的", () => {
    const missing = toEntry(item({ id: 4, lastOpenTime: 30, fileMissing: true }));
    expect(ids(recentEntries([a, b, c, missing]))).toEqual([3, 1]);
  });
});

describe("formatDay", () => {
  const now = new Date(2026, 8, 29, 15);
  it("今天 / 昨天 / n 天前 / 月日 / 跨年带年份", () => {
    expect(formatDay(null, now)).toBe("—");
    expect(formatDay(new Date(2026, 8, 29, 1).getTime(), now)).toBe("今天");
    expect(formatDay(new Date(2026, 8, 28, 23).getTime(), now)).toBe("昨天");
    expect(formatDay(new Date(2026, 8, 25).getTime(), now)).toBe("4 天前");
    expect(formatDay(new Date(2026, 5, 3).getTime(), now)).toBe("6/3");
    expect(formatDay(new Date(2025, 11, 31).getTime(), now)).toBe("2025/12/31");
  });
});

describe("fileNameFromUrl", () => {
  it("取路径末段并解码，没有后缀补 .pdf，非法链接返回空", () => {
    expect(fileNameFromUrl("https://arxiv.org/pdf/1706.03762")).toBe("1706.03762.pdf");
    expect(fileNameFromUrl("https://x.com/docs/%E6%8A%A5%E5%91%8A.pdf?x=1")).toBe("报告.pdf");
    expect(fileNameFromUrl("https://x.com/")).toBe("");
    expect(fileNameFromUrl("not a url")).toBe("");
  });
});

describe("buildPdfTagTree", () => {
  it("计数含子标签，同一文件在父级只计一次；空标签也进树", () => {
    const tree = buildPdfTagTree(
      [{ tags: ["课程/机器学习", "课程/操作系统"] }, { tags: ["课程/机器学习/讲义"] }],
      ["待整理"]
    );
    const course = tree.find(n => n.path === "课程")!;
    expect(course.count).toBe(2);
    expect(course.children.find(n => n.name === "机器学习")?.count).toBe(2);
    expect(tree.find(n => n.path === "待整理")?.count).toBe(0);
  });
});

describe("BibTeX", () => {
  const fields = {
    title: "Tree of Thoughts: Deliberate Problem Solving",
    author: "Shunyu Yao, Dian Yu",
    year: 2023,
    venue: "NeurIPS",
    doi: "10.48550/arXiv.2305.10601",
  };

  it("导出后再解析得到同样的元数据", () => {
    expect(parseBibtex(formatBibtex(fields, "yao2023tree"))).toEqual({
      title: fields.title,
      author: fields.author,
      pubYear: fields.year,
      venue: fields.venue,
      doi: fields.doi,
    });
  });

  it("解析「姓, 名」、嵌套花括号与引号值，非 BibTeX 返回 null", () => {
    const text = `@inproceedings{k, title = {The {BERT} Model}, author = "Devlin, Jacob and Chang, Ming-Wei", year = 2019, booktitle = {NAACL}}`;
    expect(parseBibtex(text)).toEqual({
      title: "The BERT Model",
      author: "Jacob Devlin, Ming-Wei Chang",
      pubYear: 2019,
      venue: "NAACL",
    });
    expect(parseBibtex("just a title")).toBeNull();
  });

  it("粘贴多篇文献时只读取第一条完整记录，不串用后续文献的字段", () => {
    const first = '@article{first, title={The {First} Paper}, author="Alice Author"}';
    const second = "@book{second, title={Other Paper}, year=2024, publisher={Other Publisher}}";
    expect(parseBibtex(`${first}\n${second}`)).toEqual({
      title: "The First Paper",
      author: "Alice Author",
    });
    expect(parseBibtex("@article{broken, title={Unfinished}\n" + second)).toBeNull();
  });
});

describe("folderImportTag", () => {
  it("接在当前标签下时丢掉顶层文件夹名，以文件夹为起点时保留，平铺只打当前标签", () => {
    const dirs = ["机器学习", "讲义"];
    expect(folderImportTag(dirs, "under", "课程")).toBe("课程/讲义");
    expect(folderImportTag(["机器学习"], "under", "课程")).toBe("课程");
    expect(folderImportTag(dirs, "root", "课程")).toBe("机器学习/讲义");
    expect(folderImportTag(dirs, "flat", "课程")).toBe("课程");
    expect(folderImportTag([], "root", null)).toBe("");
  });
});

describe("findIdentifierInText", () => {
  it("arXiv 角标优先于正文里的引用 DOI；DOI 去掉句末标点", () => {
    expect(findIdentifierInText("see doi 10.1145/1.2 ... arXiv:2305.10601v2 [cs.CL]")).toBe(
      "arXiv:2305.10601"
    );
    expect(findIdentifierInText("DOI: 10.1038/nature14539.")).toBe("10.1038/nature14539");
    expect(findIdentifierInText("Lecture 4: Backprop")).toBeNull();
    expect(findIdentifierInText("arXiv:hep-th/9901001v3 [hep-th]")).toBe("arXiv:hep-th/9901001");
  });
});

describe("sanitizePdfMetadata", () => {
  it("保留有效的论文标题与作者（含短姓名）", () => {
    expect(
      sanitizePdfMetadata(
        { title: "  Attention Is\tAll You Need ", author: "Andrew Ng" },
        "1706.03762.pdf"
      )
    ).toEqual({ title: "Attention Is All You Need", author: "Andrew Ng" });
    expect(sanitizePdfMetadata({ title: "深度学习导论", author: "张三" }, "lec01.pdf")).toEqual({
      title: "深度学习导论",
      author: "张三",
    });
  });

  it("过滤 Office 模板名、占位标题、路径、扩展名与同文件名标题", () => {
    for (const bad of [
      "Microsoft Word - lec04.docx",
      "Microsoft PowerPoint - Week 3",
      "PowerPoint Presentation",
      "Slide 1",
      "Untitled Document",
      "无标题",
      "幻灯片 1",
      "C:\\Users\\alice\\lec04.pdf",
      "/Users/alice/paper.pdf",
      "report_final.docx",
      "IMG_20260501",
      "20260501",
      "lec04",
      "lec04.PDF",
    ]) {
      expect(sanitizePdfMetadata({ title: bad }, "lec04.pdf").title, bad).toBeNull();
    }
  });

  it("过滤系统与办公软件默认作者占位符", () => {
    for (const bad of [
      "Admin",
      "Microsoft Office User",
      "HP User",
      "Unknown",
      "默认用户",
      "12345",
    ]) {
      expect(sanitizePdfMetadata({ author: bad }, "paper.pdf").author, bad).toBeNull();
    }
  });
});
