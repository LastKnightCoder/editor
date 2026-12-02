import { dialog, ipcMain } from "electron";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, posix } from "node:path";
import ExcelJS from "exceljs";
import { fromBufferPromise } from "yauzl";
import { parser as xmlParser } from "sax";
import { StringDecoder } from "node:string_decoder";
import { TextDecoder } from "node:util";
import { parseDelimited, toCsv, type ExportCell, type RawCell } from "@tau/database/model";
import type { Module } from "../types/module";

/** 读入文件的大小上限：超过的表格在渲染进程里也无法稳定导入 */
const FILE_BYTE_LIMIT = 64 * 1024 * 1024;
/** 单张工作表读取的行数上限，留出余量给「超过上限」的提示 */
const SHEET_ROW_LIMIT = 200_000;
const WORKBOOK_BYTE_LIMIT = 128 * 1024 * 1024;
const CELL_LIMIT = 1_000_000;
const WORKBOOK_ENTRY_LIMIT = 10_000;
const EXTENSIONS = ["csv", "tsv", "xlsx"];

export interface ImportSheet {
  name: string;
  rows: RawCell[][];
}

export interface ImportFile {
  name: string;
  sheets: ImportSheet[];
}

export interface ExportRequest {
  format: "csv" | "xlsx";
  fileName: string;
  headers: string[];
  rows: ExportCell[][];
}

/** Excel 的日期按「表面上的本地时间」存成 UTC，转回本地时刻 */
const excelDateToLocal = (date: Date) =>
  new Date(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds()
  ).getTime();

const localToExcelDate = (time: number) => {
  const date = new Date(time);
  return new Date(
    Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds()
    )
  );
};

function excelCell(value: ExcelJS.CellValue): RawCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value;
  if (value instanceof Date) return { date: excelDateToLocal(value) };
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map(part => part.text).join("");
    if ("formula" in value || "sharedFormula" in value) {
      if (!("result" in value))
        throw new Error("Excel 中有尚未计算的公式，请重新计算并保存文件后再导入");
      return excelCell((value.result ?? null) as ExcelJS.CellValue);
    }
    if ("text" in value) return String(value.text ?? "");
    if ("error" in value) return null;
  }
  return String(value);
}

/** 先以有界流校验压缩包，避免完整 Workbook 加载后才发现超限；隐藏工作表同样计入。 */
async function checkWorkbook(buffer: Buffer): Promise<Map<string, Set<string>>> {
  const zip = await fromBufferPromise(buffer, { lazyEntries: true, autoClose: false });
  let declaredBytes = 0;
  let actualBytes = 0;
  let totalCells = 0;
  let cellCount = 0;
  let entries = 0;
  const names = new Map<string, string>();
  const targets = new Map<string, string>();
  const blanks = new Map<string, Set<string>>();
  try {
    for await (const entry of zip.eachEntry()) {
      declaredBytes += entry.uncompressedSize;
      if (++entries > WORKBOOK_ENTRY_LIMIT || declaredBytes > WORKBOOK_BYTE_LIMIT)
        throw new Error("Excel 解压后内容过大，请拆分后导入");
      if (entry.fileName.endsWith("/")) continue;
      const sheet = /^xl\/worksheets\/[^/]+\.xml$/.test(entry.fileName);
      const metadata =
        entry.fileName === "xl/workbook.xml" || entry.fileName === "xl/_rels/workbook.xml.rels";
      const parser = sheet || metadata ? xmlParser(true, { xmlns: true }) : null;
      let cellAddress = "";
      let stringCell = false;
      let formula = false;
      let cached = false;
      let inValue = false;
      let hasText = false;
      const emptyResults = new Set<string>();
      let rowCount = 0;
      let maxRow = 0;
      let maxColumn = 0;
      let rowColumn = 0;
      if (parser) {
        parser.ondoctype = () => {
          throw new Error("Excel 工作表格式无效");
        };
        parser.onopentag = tag => {
          const local = "local" in tag ? tag.local : tag.name;
          const attribute = (name: string) => {
            const value = tag.attributes[name];
            return typeof value === "string" ? value : value?.value;
          };
          if (metadata) {
            if (local === "sheet") names.set(attribute("r:id") ?? "", attribute("name") ?? "");
            if (local === "Relationship")
              targets.set(attribute("Id") ?? "", attribute("Target") ?? "");
            return;
          }
          if (local === "row") {
            rowCount++;
            maxRow = Math.max(maxRow, rowCount, Number(attribute("r")) || 0);
            rowColumn = 0;
            if (maxRow > SHEET_ROW_LIMIT) throw new Error(`Excel 工作表超过 ${SHEET_ROW_LIMIT} 行`);
          } else if (local === "c") {
            cellAddress = attribute("r") ?? "";
            stringCell = attribute("t") === "str";
            formula = cached = inValue = hasText = false;
            if (++cellCount > CELL_LIMIT) throw new Error("Excel 单元格过多，请拆分后导入");
            const letters = /^[A-Z]+/.exec(attribute("r") ?? "")?.[0];
            rowColumn = letters
              ? [...letters].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0)
              : rowColumn + 1;
            maxColumn = Math.max(maxColumn, rowColumn);
          } else if (local === "f") formula = true;
          else if (local === "v") {
            cached = true;
            inValue = true;
          }
          if (totalCells + maxRow * maxColumn > CELL_LIMIT)
            throw new Error("Excel 单元格过多，请拆分后导入");
        };
        parser.ontext = text => {
          if (inValue && text.length) hasText = true;
        };
        parser.onclosetag = name => {
          const local = name.split(":").pop();
          if (local === "v") inValue = false;
          if (local === "c" && stringCell && formula && cached && !hasText)
            emptyResults.add(cellAddress);
        };
      }
      const stream = await zip.openReadStreamPromise(entry);
      const decoder = new StringDecoder("utf8");
      try {
        for await (const chunk of stream) {
          actualBytes += chunk.length;
          if (actualBytes > WORKBOOK_BYTE_LIMIT)
            throw new Error("Excel 解压后内容过大，请拆分后导入");
          parser?.write(decoder.write(chunk));
        }
        parser?.write(decoder.end()).close();
      } finally {
        stream.destroy();
      }
      totalCells += maxRow * maxColumn;
      if (emptyResults.size) blanks.set(entry.fileName, emptyResults);
    }
  } finally {
    zip.close();
  }
  const byName = new Map<string, Set<string>>();
  for (const [id, name] of names) {
    const target = targets.get(id);
    if (!target) continue;
    const path = target.startsWith("/") ? target.slice(1) : posix.join("xl", target);
    const cells = blanks.get(path);
    if (cells) byName.set(name, cells);
  }
  return byName;
}

function decodeTableText(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe)
    return new TextDecoder("utf-16le", { fatal: true }).decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff)
    return new TextDecoder("utf-16be", { fatal: true }).decode(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    if (buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])))
      throw new Error("CSV 的 UTF-8 编码无效");
    try {
      return new TextDecoder("gb18030", { fatal: true }).decode(buffer);
    } catch {
      throw new Error("无法识别文件编码，请另存为 UTF-8 CSV 后再导入");
    }
  }
}

async function readWorkbook(buffer: Buffer): Promise<ImportSheet[]> {
  const blankFormulas = await checkWorkbook(buffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  return workbook.worksheets
    .filter(sheet => sheet.state === "visible")
    .map(sheet => {
      if (sheet.rowCount > SHEET_ROW_LIMIT)
        throw new Error(`工作表「${sheet.name}」超过 ${SHEET_ROW_LIMIT} 行`);
      const rows: RawCell[][] = [];
      sheet.eachRow({ includeEmpty: true }, row => {
        const cells: RawCell[] = [];
        row.eachCell({ includeEmpty: true }, (cell, column) => {
          // Cell.value 会省略 0、false 等公式缓存，专用 getter 保留这些结果。
          const value =
            cell.type === ExcelJS.ValueType.Formula
              ? cell.result !== undefined
                ? cell.result
                : blankFormulas.get(sheet.name)?.has(cell.address)
                  ? null
                  : cell.value
              : cell.value;
          cells[column - 1] = excelCell(value);
        });
        rows.push(Array.from(cells, cell => cell ?? null));
      });
      return { name: sheet.name, rows };
    })
    .filter(sheet => sheet.rows.length);
}

/** 读取 CSV、TSV 或 .xlsx；不支持的扩展名抛错 */
export async function readTableFile(path: string): Promise<ImportFile> {
  const extension = extname(path).slice(1).toLowerCase();
  if (!EXTENSIONS.includes(extension)) throw new Error("只能导入 CSV、TSV 或 Excel（.xlsx）文件");
  const info = await stat(path);
  if (!info.isFile()) throw new Error("请选择表格文件");
  if (info.size > FILE_BYTE_LIMIT) throw new Error("文件超过 64 MB，请拆开后分次导入");
  const buffer = await readFile(path);
  if (buffer.length > FILE_BYTE_LIMIT) throw new Error("文件超过 64 MB，请拆开后分次导入");
  const name = basename(path);
  if (extension === "xlsx") return { name, sheets: await readWorkbook(buffer) };
  const rows = parseDelimited(decodeTableText(buffer), extension === "tsv" ? "\t" : ",", {
    maxRows: SHEET_ROW_LIMIT,
    maxCells: CELL_LIMIT,
  });
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (rows.length * width > CELL_LIMIT) throw new Error("表格展开后的单元格过多，请拆分后导入");
  return { name, sheets: [{ name: name.replace(/\.[^.]+$/, ""), rows }] };
}

/** 工作表名不能含 []:*?/\，最长 31 个字符 */
const sheetName = (name: string) =>
  name
    .replace(/[[\]:*?/\\]/g, " ")
    .trim()
    .slice(0, 31) || "Sheet1";

export async function workbookBuffer(request: ExportRequest): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName(request.fileName));
  sheet.addRow(request.headers).font = { bold: true };
  for (const row of request.rows) {
    const added = sheet.addRow(
      row.map(cell =>
        cell !== null && typeof cell === "object" ? localToExcelDate(cell.date) : cell
      )
    );
    row.forEach((cell, index) => {
      if (cell === null || typeof cell !== "object") return;
      const date = new Date(cell.date);
      added.getCell(index + 1).numFmt =
        date.getHours() || date.getMinutes() ? "yyyy-mm-dd hh:mm" : "yyyy-mm-dd";
    });
  }
  sheet.columns.forEach((column, index) => {
    const longest = Math.max(
      request.headers[index]?.length ?? 0,
      ...request.rows.slice(0, 200).map(row => String(row[index] ?? "").length)
    );
    column.width = Math.min(48, Math.max(10, longest + 2));
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** 文件名里不能出现的字符换成空格 */
const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|]/g, " ").trim() || "数据库";

class DataTableIo implements Module {
  name = "data-table-io";

  async init() {
    ipcMain.handle("data-table-io:pick-file", async (): Promise<ImportFile | null> => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "CSV / Excel", extensions: EXTENSIONS }],
      });
      const [path] = result.filePaths;
      return result.canceled || !path ? null : readTableFile(path);
    });
    ipcMain.handle("data-table-io:read-file", async (_event, path: unknown) => {
      if (typeof path !== "string" || !path) throw new Error("文件路径无效");
      return readTableFile(path);
    });
    ipcMain.handle("data-table-io:save-export", async (_event, request: ExportRequest) => {
      const extension = request.format === "xlsx" ? "xlsx" : "csv";
      const result = await dialog.showSaveDialog({
        defaultPath: `${safeFileName(request.fileName)}.${extension}`,
        filters: [{ name: extension === "xlsx" ? "Excel" : "CSV", extensions: [extension] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      const data =
        extension === "xlsx" ? await workbookBuffer(request) : toCsv(request.headers, request.rows);
      await writeFile(result.filePath, data);
      return { canceled: false, filePath: result.filePath };
    });
  }
}

export default new DataTableIo();
