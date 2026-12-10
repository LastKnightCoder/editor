import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yauzl from "yauzl";
import { createStoreZip } from "./epub-fixtures";
import { extractEpubChapters, parseEpubMetadataAndCover } from "../epub-parser";

describe("主进程 EPUB 解析器（OPF 元数据 / 封面 / 章节纯文本）", () => {
  let dir: string;
  let epubPath: string;
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tau-epub-parser-"));
    epubPath = join(dir, "sample.epub");
    const zip = createStoreZip([
      { name: "mimetype", content: "application/epub+zip" },
      {
        name: "META-INF/container.xml",
        content: `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
      },
      {
        name: "OEBPS/content.opf",
        content: `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>设计心理学</dc:title>
    <dc:creator>唐·诺曼</dc:creator>
    <dc:publisher>中信出版社</dc:publisher>
    <dc:date>2015-05-01</dc:date>
    <dc:identifier>urn:isbn:9787508648330</dc:identifier>
    <dc:language>zh-CN</dc:language>
    <dc:description>关于日常物品的示能与心智模型。</dc:description>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`,
      },
      {
        name: "OEBPS/nav.xhtml",
        content: `<html><body><nav epub:type="toc"><ol>
  <li><a href="text/ch1.xhtml">第一章 示能与意符</a></li>
  <li><a href="text/ch2.xhtml">第二章 概念模型</a></li>
</ol></nav></body></html>`,
      },
      { name: "OEBPS/images/cover.png", content: fakePng },
      {
        name: "OEBPS/text/ch1.xhtml",
        content: `<html><head><title>Ch1</title><style>.x{color:red}</style></head>
<body><h1>第一章 示能与意符</h1><p>示能是指物理对象与人之间的关系。</p><script>bad()</script></body></html>`,
      },
      {
        name: "OEBPS/text/ch2.xhtml",
        content: `<html><body><h2>第二章 概念模型</h2><p>好的设计提供清晰反馈与自然映射。</p></body></html>`,
      },
    ]);
    writeFileSync(epubPath, zip);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("解析 OPF 书目元数据与封面字节", async () => {
    const parsed = await parseEpubMetadataAndCover(epubPath);
    expect(parsed).toMatchObject({
      title: "设计心理学",
      author: "唐·诺曼",
      publisher: "中信出版社",
      pubYear: 2015,
      isbn: "9787508648330",
      language: "zh-CN",
      chapterCount: 2,
    });
    expect(parsed.summary).toContain("示能与心智模型");
    expect(parsed.cover).not.toBeNull();
    expect(parsed.cover?.ext).toBe(".png");
    expect(Buffer.from(parsed.cover!.bytes).equals(fakePng)).toBe(true);
  });

  it("按 spine 顺序提取章节纯文本，剔除 style/script 并映射 TOC 标题", async () => {
    const chapters = await extractEpubChapters(epubPath);
    expect(chapters).toHaveLength(2);
    expect(chapters[0].chapterIndex).toBe(0);
    expect(chapters[0].chapterTitle).toBe("第一章 示能与意符");
    expect(chapters[0].text).toContain("示能是指物理对象与人之间的关系。");
    expect(chapters[0].text).not.toContain("bad()");
    expect(chapters[0].text).not.toContain("color:red");
    expect(chapters[1].chapterIndex).toBe(1);
    expect(chapters[1].chapterTitle).toBe("第二章 概念模型");
    expect(chapters[1].text).toContain("自然映射");
  });
  it("非线性封面保留 spine 编号，引用章节与阅读器一致", async () => {
    writeFileSync(
      epubPath,
      createStoreZip([
        {
          name: "META-INF/container.xml",
          content: '<container><rootfile full-path="book.opf"/></container>',
        },
        {
          name: "book.opf",
          content:
            '<package><manifest><item id="cover" href="cover.xhtml"/><item id="text" href="text.xhtml"/></manifest><spine><itemref idref="cover" linear="no"/><itemref idref="text"/></spine></package>',
        },
        { name: "cover.xhtml", content: "<html><body>封面</body></html>" },
        { name: "text.xhtml", content: "<html><body>正文</body></html>" },
      ])
    );
    const chapters = await extractEpubChapters(epubPath);
    expect(chapters.map(c => [c.chapterIndex, c.text])).toEqual([
      [0, "封面"],
      [1, "正文"],
    ]);
  });

  it("中央目录损坏时关闭已打开的 ZIP 而不泄漏句柄", async () => {
    const zip = createStoreZip([{ name: "a", content: "x" }]);
    zip.writeUInt32LE(0, zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])));
    writeFileSync(epubPath, zip);
    const closed = vi.spyOn(yauzl.ZipFile.prototype, "close");
    try {
      await expect(parseEpubMetadataAndCover(epubPath)).rejects.toThrow();
      expect(closed).toHaveBeenCalled();
      expect(closed.mock.contexts.every(zip => zip instanceof yauzl.ZipFile && !zip.isOpen)).toBe(
        true
      );
    } finally {
      closed.mockRestore();
    }
  });
});
