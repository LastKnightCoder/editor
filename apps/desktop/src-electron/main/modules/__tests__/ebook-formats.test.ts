// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TXT_PARSE_OPTIONS,
  compileSafeChapterRegex,
  decodeTxtBytes,
  sampleTxtForAi,
  splitTxtBytes,
} from "@tau/epub-engine/txt";
import { isMobiDrmError, isMobiDrmProtected, parseMobiBuffer } from "@tau/epub-engine/mobi";
import { extractEbookChapters, parseEbookMetadataAndCover } from "../ebook-parser";

const workerFixture = vi.hoisted(() => ({ path: "" }));
vi.mock("../ebook-parser-client", async importOriginal => {
  const module = await importOriginal<typeof import("../ebook-parser-client")>();
  return {
    ...module,
    default: {
      parseMobi: (path: string, signal?: AbortSignal) =>
        new module.EbookParserClient(workerFixture.path).parseMobi(path, signal),
      parseTxt: (
        path: string,
        options?: import("@tau/epub-engine/txt").TxtParseOptions,
        signal?: AbortSignal
      ) => new module.EbookParserClient(workerFixture.path).parseTxt(path, options, signal),
    },
  };
});
let workerDirectory: string;
beforeAll(async () => {
  workerDirectory = mkdtempSync(join(tmpdir(), "tau-mobi-worker-"));
  workerFixture.path = join(workerDirectory, "worker.cjs");
  await build({
    entryPoints: [resolve("src-electron/main/workers/ebook-parse.worker.ts")],
    outfile: workerFixture.path,
    bundle: true,
    platform: "node",
    format: "cjs",
  });
});
afterAll(() => rmSync(workerDirectory, { recursive: true, force: true }));

function packMobiRecords(records: Buffer[]): Buffer {
  const header = Buffer.alloc(80 + records.length * 8);
  header.write("BOOKMOBI", 60);
  header.writeUInt16BE(records.length, 76);
  let offset = header.length;
  records.forEach((record, i) => {
    header.writeUInt32BE(offset, 78 + i * 8);
    offset += record.length;
  });
  return Buffer.concat([header, ...records]);
}

function buildMinimalMobi6Buffer(opts: {
  title: string;
  author?: string;
  html: string;
  encryption?: number;
  coverBytes?: Uint8Array;
  boundary?: number;
  extraRecords?: Buffer[];
}): Buffer {
  const htmlBytes = Buffer.from(opts.html, "utf8");
  const titleBytes = Buffer.from(opts.title, "utf8");

  // 构造 EXTH 段（author + optional coverOffset）
  const exthRecords: Buffer[] = [];
  if (opts.author) {
    const val = Buffer.from(opts.author, "utf8");
    const rec = Buffer.alloc(8 + val.length);
    rec.writeUInt32BE(100, 0); // EXTH author
    rec.writeUInt32BE(rec.length, 4);
    val.copy(rec, 8);
    exthRecords.push(rec);
  }
  if (opts.coverBytes) {
    const rec = Buffer.alloc(12);
    rec.writeUInt32BE(201, 0); // EXTH coverOffset
    rec.writeUInt32BE(12, 4);
    rec.writeUInt32BE(0, 8); // resourceStart + 0
    exthRecords.push(rec);
  }
  if (opts.boundary !== undefined) {
    const rec = Buffer.alloc(12);
    rec.writeUInt32BE(121, 0);
    rec.writeUInt32BE(12, 4);
    rec.writeUInt32BE(opts.boundary, 8);
    exthRecords.push(rec);
  }
  const exthBody = Buffer.concat(exthRecords);
  const exthHeader = Buffer.alloc(12 + exthBody.length);
  exthHeader.write("EXTH", 0, "ascii");
  exthHeader.writeUInt32BE(exthHeader.length, 4);
  exthHeader.writeUInt32BE(exthRecords.length, 8);
  exthBody.copy(exthHeader, 12);

  const mobiHeaderLen = 232;
  const titleOffset = 16 + mobiHeaderLen + exthHeader.length;
  const rec0 = Buffer.alloc(titleOffset + titleBytes.length);
  // PalmDOC header (16 bytes)
  rec0.writeUInt16BE(1, 0); // compression = none
  rec0.writeUInt32BE(htmlBytes.length, 4);
  rec0.writeUInt16BE(1, 8); // numTextRecords = 1
  rec0.writeUInt16BE(4096, 10);
  rec0.writeUInt16BE(opts.encryption ?? 0, 12);
  // MOBI header (starts at 16)
  rec0.write("MOBI", 16, "ascii");
  rec0.writeUInt32BE(mobiHeaderLen, 20);
  rec0.writeUInt32BE(2, 24);
  rec0.writeUInt32BE(65001, 28); // UTF-8
  rec0.writeUInt32BE(12345, 32); // uid
  rec0.writeUInt32BE(6, 36); // MOBI6
  rec0.writeUInt32BE(titleOffset, 84);
  rec0.writeUInt32BE(titleBytes.length, 88);
  rec0.writeUInt8(0x04, 95); // zh
  rec0.writeUInt32BE(2, 108); // resourceStart = record 2
  rec0.writeUInt32BE(0xffffffff, 112); // huffcdic
  rec0.writeUInt32BE(0x40, 128); // exthFlag
  rec0.writeUInt32BE(0, 240); // trailingFlags
  rec0.writeUInt32BE(0xffffffff, 244); // indx
  exthHeader.copy(rec0, 16 + mobiHeaderLen);
  titleBytes.copy(rec0, titleOffset);

  const records: Buffer[] = [rec0, htmlBytes];
  if (opts.coverBytes) records.push(Buffer.from(opts.coverBytes));
  records.push(...(opts.extraRecords ?? []));

  const headerSize = 78 + records.length * 8 + 2;
  const pdb = Buffer.alloc(headerSize);
  pdb.write(opts.title.slice(0, 31), 0, "ascii");
  pdb.write("BOOK", 60, "ascii");
  pdb.write("MOBI", 64, "ascii");
  pdb.writeUInt16BE(records.length, 76);

  let offset = headerSize;
  records.forEach((rec, i) => {
    pdb.writeUInt32BE(offset, 78 + i * 8);
    offset += rec.length;
  });

  return Buffer.concat([pdb, ...records]);
}

describe("TXT 与 MOBI/AZW3 格式解析契约", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("TXT 自动探测 GB18030 中文编码与 UTF-8 BOM 并准确分章", () => {
    // GB18030 编码的「第1章 开端\n正文内容」
    const gbBytes = new Uint8Array([
      0xb5, 0xda, 0x31, 0xd5, 0xc2, 0x20, 0xbf, 0xaa, 0xb6, 0xcb, 0x0a, 0xd5, 0xfd, 0xce, 0xc4,
      0xc4, 0xda, 0xc8, 0xdd,
    ]);
    const decoded = decodeTxtBytes(gbBytes, "auto");
    expect(decoded.detectedEncoding).toBe("GB18030");
    expect(decoded.text).toBe("第1章 开端\n正文内容");

    const split = splitTxtBytes(gbBytes);
    expect(split.matchedByRule).toBe(true);
    expect(split.chapters).toHaveLength(1);
    expect(split.chapters[0]).toMatchObject({ title: "第1章 开端", text: "正文内容" });
  });

  it("TXT 自定义分章只跳过确认的目录，并在重叠量词下保持正确匹配", () => {
    const raw = [
      "目录",
      "【1934年秋】北平来信",
      "【1934年冬】雪夜寄友人",
      "【1935年春】上海书简",
      "",
      "【1934年秋】北平来信",
      "近日北平秋风起自西山，窗外槐叶已黄。",
      "",
      "【1934年冬】雪夜寄友人",
      "大雪封门三日，炭炉微红。",
      "",
      "【1935年春】上海书简",
      "抵沪已旬日，寓居霞飞路小楼。",
    ].join("\n");

    const split = splitTxtBytes(new TextEncoder().encode(raw), {
      chapterPattern: "^\\s*【\\d{4}年[^】]+】.*$",
      skipLeadingToc: true,
    });
    expect(split.matchedByRule).toBe(true);
    expect(split.skippedTocLines).toBeGreaterThan(0);
    expect(split.chapters.map(c => c.title)).toEqual([
      "【1934年秋】北平来信",
      "【1934年冬】雪夜寄友人",
      "【1935年春】上海书简",
    ]);

    // 审查复现：重叠交替在 V8 回溯匹配中会卡死，安全匹配器必须给出正确结果。
    for (const pattern of ["^(a|aa)+$", "^((a+)+)+$", "^(a?){120}a{120}$"]) {
      const compiled = compileSafeChapterRegex(pattern);
      expect(compiled.error).toBeNull();
      expect(compiled.regex?.test("a".repeat(46) + "!")).toBe(false);
    }
    expect(compileSafeChapterRegex("^(a)\\1$").error).toContain("反向引用");
    expect(compileSafeChapterRegex("(?=a)a").error).toContain("环视");
  });

  it("TXT AI 采样器在超大文本下严格控制输出长度上限，且覆盖前中后章节信号", () => {
    const chunks: string[] = [];
    for (let i = 1; i <= 200; i += 1) {
      chunks.push(`第${i}章 章节${i}\n${"这是一段用于填充正文的测试内容。".repeat(80)}\n`);
    }
    const huge = chunks.join("\n");
    expect(huge.length).toBeGreaterThan(200_000);

    const sample = sampleTxtForAi(huge);
    expect(sample.formattedPromptSample.length).toBeLessThanOrEqual(3600);
    expect(sample.candidateLines.length).toBeLessThanOrEqual(45);
    expect(sample.formattedPromptSample).toContain("第1章");
    expect(sample.formattedPromptSample).toContain("第200章");
  });

  it("MOBI 无 DOM 解析提取书目元数据、封面与按 <mbp:pagebreak> 对齐的章节正文", async () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(32).fill(0x11)]);
    const mobiBuf = buildMinimalMobi6Buffer({
      title: "测试 MOBI 书籍",
      author: "张三",
      html: "<html><body><h1>第一章 起步</h1><p>第一段正文。</p><mbp:pagebreak/><h1>第二章 深入</h1><p>第二段正文。</p></body></html>",
      coverBytes: fakeJpeg,
    });

    expect(isMobiDrmProtected(mobiBuf)).toBe(false);
    const parsed = await parseMobiBuffer(mobiBuf);
    expect(parsed.metadata.title).toBe("测试 MOBI 书籍");
    expect(parsed.metadata.author).toEqual(["张三"]);
    expect(parsed.coverExt).toBe(".jpg");
    expect(parsed.sections).toHaveLength(2);

    const dir = mkdtempSync(join(tmpdir(), "tau-mobi-test-"));
    tempDirs.push(dir);
    const filePath = join(dir, "sample.mobi");
    writeFileSync(filePath, mobiBuf);

    const meta = await parseEbookMetadataAndCover(filePath, "mobi");
    expect(meta.title).toBe("测试 MOBI 书籍");
    expect(meta.author).toBe("张三");
    expect(meta.cover?.ext).toBe(".jpg");
    expect(meta.chapterCount).toBe(2);

    const chapters = await extractEbookChapters(filePath, "mobi");
    expect(chapters).toHaveLength(2);
    expect(chapters[0]).toMatchObject({ chapterIndex: 0, chapterTitle: "第一章 起步" });
    expect(chapters[0].text).toContain("第一段正文");
    expect(chapters[1]).toMatchObject({ chapterIndex: 1, chapterTitle: "第二章 深入" });
    expect(chapters[1].text).toContain("第二段正文");
  });

  it("MOBI / AZW3 含 DRM 加密时被快速拦截并抛出明确错误", async () => {
    const encryptedBuf = buildMinimalMobi6Buffer({
      title: "Encrypted Book",
      html: "<html><body>secret</body></html>",
      encryption: 2,
    });
    expect(isMobiDrmProtected(encryptedBuf)).toBe(true);
    await expect(parseMobiBuffer(encryptedBuf)).rejects.toThrow("MOBI_DRM_ENCRYPTED");
    try {
      await parseMobiBuffer(encryptedBuf);
    } catch (error) {
      expect(isMobiDrmError(error)).toBe(true);
    }
  });
  it("有目录标记且正文没有空行时保留第一章的所有短正文", () => {
    const text =
      "目录\n第1章 开端\n第2章 中段\n第3章 结尾\n第1章 开端\n正文第一行\n正文第二行\n\n第2章 中段\n正文第三行";
    const split = splitTxtBytes(new TextEncoder().encode(text), { skipLeadingToc: true });
    expect(split.chapters[0].title).toBe("第1章 开端");
    expect(split.chapters[0].text).toContain("正文第一行\n正文第二行");
    const poem = "春眠不觉晓\n处处闻啼鸟";
    const prefaced = splitTxtBytes(new TextEncoder().encode(poem + "\n第1章 开端\n正文"));
    expect(prefaced.chapters[0].text).toBe(poem);
    const uncertain = "目录\n版权声明\n保留这一页\n正文短诗\n\n第1章 开端\n正文";
    const retained = splitTxtBytes(new TextEncoder().encode(uncertain), { skipLeadingToc: true });
    expect(retained.skippedTocLines).toBe(0);
    expect(retained.chapters[0].text).toContain("版权声明");
  });

  it("combo MOBI 任意一部分加密时都拒绝，畸形和截断记录明确失败", async () => {
    const encrypted = buildMinimalMobi6Buffer({
      title: "Encrypted",
      html: "secret",
      encryption: 2,
    });
    const encryptedHeader = encrypted.subarray(
      encrypted.readUInt32BE(78),
      encrypted.readUInt32BE(86)
    );
    const combo = buildMinimalMobi6Buffer({
      title: "Combo",
      html: "plain",
      boundary: 2,
      extraRecords: [encryptedHeader],
    });
    expect(isMobiDrmProtected(combo)).toBe(true);
    await expect(parseMobiBuffer(combo)).rejects.toThrow("MOBI_DRM_ENCRYPTED");
    for (const length of [0, 67, 78, 85, 100])
      expect(() => isMobiDrmProtected(combo.subarray(0, length))).not.toThrow();
    const malformed = Buffer.from(combo);
    malformed.writeUInt32BE(malformed.length + 1, 78);
    await expect(parseMobiBuffer(malformed)).rejects.toThrow(/range|offset/i);
  });

  it("零长度 HUFF 码在共享解析和真实主进程工作线程中均被拒绝", async () => {
    const base = buildMinimalMobi6Buffer({ title: "HUFF", html: "text" });
    const header = Buffer.from(base.subarray(base.readUInt32BE(78), base.readUInt32BE(86)));
    header.writeUInt16BE(17480, 0);
    header.writeUInt32BE(2, 112);
    header.writeUInt32BE(2, 116);
    const huff = Buffer.alloc(1296);
    huff.write("HUFF");
    huff.writeUInt32BE(16, 8);
    huff.writeUInt32BE(1040, 12);
    for (let i = 0; i < 256; i++) huff.writeUInt32BE(0x80, 16 + i * 4);
    const cdic = Buffer.alloc(20);
    cdic.write("CDIC");
    cdic.writeUInt32BE(16, 4);
    cdic.writeUInt32BE(1, 8);
    cdic.writeUInt32BE(1, 12);
    cdic.writeUInt16BE(2, 16);
    cdic.writeUInt16BE(0x8000, 18);
    const malformed = packMobiRecords([header, Buffer.from([0]), huff, cdic]);
    await expect(parseMobiBuffer(malformed)).rejects.toThrow("Invalid HUFF code length");
    const dir = mkdtempSync(join(tmpdir(), "tau-huff-test-"));
    tempDirs.push(dir);
    const file = join(dir, "malformed.mobi");
    writeFileSync(file, malformed);
    await expect(parseEbookMetadataAndCover(file, "mobi")).rejects.toThrow(
      "Invalid HUFF code length"
    );
  });
  it("TXT 的编码与章节契约在真实工作线程中保持一致，并支持取消", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tau-txt-worker-"));
    tempDirs.push(dir);
    const path = join(dir, "encoded.txt");
    writeFileSync(
      path,
      Buffer.from("\uFEFF第1章 开端\r\n保留短正文\r\n第2章 中段\r\n第二段正文", "utf16le")
    );
    const chapters = await extractEbookChapters(path, "txt", { txt: DEFAULT_TXT_PARSE_OPTIONS });
    expect(
      chapters.map(chapter => [chapter.chapterIndex, chapter.chapterTitle, chapter.text])
    ).toEqual([
      [0, "第1章 开端", "保留短正文"],
      [1, "第2章 中段", "第二段正文"],
    ]);
    const { EbookParserClient } = await import("../ebook-parser-client");
    const controller = new AbortController();
    const pending = new EbookParserClient(workerFixture.path).parseTxt(
      path,
      DEFAULT_TXT_PARSE_OPTIONS,
      controller.signal
    );
    controller.abort();
    await expect(pending).rejects.toThrow("已取消");
  });
});
