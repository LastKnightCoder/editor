// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import AdmZip from "adm-zip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron");

import { readTableFile, workbookBuffer } from "../data-table-io";

describe("表格文件读写", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "tau-table-io-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("导出的 Excel 读回时保留数字、布尔、本地日期与文本", async () => {
    const day = new Date(2026, 2, 1).getTime();
    const withTime = new Date(2026, 2, 1, 14, 30).getTime();
    const path = join(dir, "书单.xlsx");
    await writeFile(
      path,
      await workbookBuffer({
        format: "xlsx",
        fileName: "书单",
        headers: ["书名", "页数", "读完", "日期", "时间"],
        rows: [["挪威的森林", 384, true, { date: day }, { date: withTime }]],
      })
    );
    const file = await readTableFile(path);
    expect(file.sheets[0].rows).toEqual([
      ["书名", "页数", "读完", "日期", "时间"],
      ["挪威的森林", 384, true, { date: day }, { date: withTime }],
    ]);
  });

  it("CSV 去掉 BOM，引号里的逗号与换行保持在同一格", async () => {
    const path = join(dir, "notes.csv");
    await writeFile(path, '﻿书名,备注\r\n"三体","长篇, 科幻\n第一部"\r\n');
    const file = await readTableFile(path);
    expect(file.sheets).toEqual([
      {
        name: "notes",
        rows: [
          ["书名", "备注"],
          ["三体", "长篇, 科幻\n第一部"],
        ],
      },
    ]);
  });

  it("不支持的扩展名直接拒绝", async () => {
    const path = join(dir, "a.xls");
    await writeFile(path, "x");
    await expect(readTableFile(path)).rejects.toThrow("只能导入");
  });

  it("中文 Excel 的 GBK CSV 与带 BOM 的 UTF-16 TSV 保留原文", async () => {
    const csv = join(dir, "gbk.csv");
    await writeFile(csv, Buffer.from([0xca, 0xe9, 0xc3, 0xfb, 0x0a, 0xc8, 0xfd, 0xcc, 0xe5]));
    expect((await readTableFile(csv)).sheets[0].rows).toEqual([["书名"], ["三体"]]);
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("书名\t备注\r\n三体\t  空白  ", "utf16le"),
    ]);
    for (const [name, bytes] of [
      ["le.tsv", utf16],
      ["be.tsv", Buffer.from(utf16).swap16()],
    ] as const) {
      const path = join(dir, name);
      await writeFile(path, bytes);
      expect((await readTableFile(path)).sheets[0].rows).toEqual([
        ["书名", "备注"],
        ["三体", "  空白  "],
      ]);
    }
  });

  it("带 UTF-8 BOM 却有非法字节的文件明确报错", async () => {
    const path = join(dir, "invalid.csv");
    await writeFile(path, Buffer.from([0xef, 0xbb, 0xbf, 0xff]));
    await expect(readTableFile(path)).rejects.toThrow("编码无效");
  });

  it("读取公式缓存、富文本、超链接显示文字与合并单元格，排除隐藏表", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("可见");
    sheet.addRow([
      { formula: "1-1", result: 0 },
      { formula: "1=2", result: false },
      { formula: 'IF(TRUE,"",1)', result: "" },
      { richText: [{ text: "富" }, { text: "文本" }] },
      { text: "官网", hyperlink: "https://example.com" },
      "合并",
    ]);
    sheet.mergeCells("F1:F2");
    workbook.addWorksheet("隐藏", { state: "hidden" }).addRow(["不导入"]);
    const path = join(dir, "types.xlsx");
    await workbook.xlsx.writeFile(path);
    expect((await readTableFile(path)).sheets).toEqual([
      {
        name: "可见",
        rows: [
          [0, false, null, "富文本", "官网", "合并"],
          [null, null, null, null, null, "合并"],
        ],
      },
    ]);
  });

  it("没有缓存结果的公式明确要求重新计算，不导入对象字符串", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("表").addRow([{ formula: "1+1" }]);
    const path = join(dir, "formula.xlsx");
    await workbook.xlsx.writeFile(path);
    await expect(readTableFile(path)).rejects.toThrow("尚未计算的公式");
  });

  async function workbookWithSheetXml(xml: string, hidden = false) {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("表", { state: hidden ? "hidden" : "visible" }).addRow(["x"]);
    const zip = new AdmZip(Buffer.from(await workbook.xlsx.writeBuffer()));
    zip.updateFile("xl/worksheets/sheet1.xml", Buffer.from(xml));
    return zip.toBuffer();
  }

  it("在完整加载前拒绝超出读取行限的工作表，隐藏表也不能绕过", async () => {
    const xml =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="200001"><c r="A200001"><v>1</v></c></row></sheetData></worksheet>';
    for (const hidden of [true, false]) {
      const path = join(dir, `rows-${hidden}.xlsx`);
      await writeFile(path, await workbookWithSheetXml(xml, hidden));
      await expect(readTableFile(path)).rejects.toThrow("超过 200000 行");
    }
  });

  it("稀疏表格的展开规模超限时拒绝，避免导入时填满巨大矩形", async () => {
    const xml =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="50000"><c r="Z50000"><v>1</v></c></row></sheetData></worksheet>';
    const path = join(dir, "wide.xlsx");
    await writeFile(path, await workbookWithSheetXml(xml));
    await expect(readTableFile(path)).rejects.toThrow("单元格过多");
  });

  it("压缩包声明的解压规模超限时在解压前拒绝", async () => {
    const zip = new AdmZip();
    zip.addFile("xl/worksheets/sheet1.xml", Buffer.from("<worksheet/>"));
    const bytes = zip.toBuffer();
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    // 伪造体积的压缩包不能让文件大小检查成为唯一防线。
    bytes.writeUInt32LE(129 * 1024 * 1024, central + 24);
    const path = join(dir, "expanded.xlsx");
    await writeFile(path, bytes);
    await expect(readTableFile(path)).rejects.toThrow("解压后内容过大");
  });
});
