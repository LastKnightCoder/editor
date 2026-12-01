import { dialog, ipcMain } from "electron";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import ExcelJS from "exceljs";
import { parseDelimited, toCsv, type ExportCell, type RawCell } from "@tau/database/model";
import type { Module } from "../types/module";

/** 读入文件的大小上限：超过的表格在渲染进程里也无法稳定导入 */
const FILE_BYTE_LIMIT = 64 * 1024 * 1024;
/** 单张工作表读取的行数上限，留出余量给「超过上限」的提示 */
const SHEET_ROW_LIMIT = 200_000;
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
    if ("result" in value) return excelCell((value.result ?? null) as ExcelJS.CellValue);
    if ("text" in value) return String(value.text ?? "");
    if ("error" in value) return null;
  }
  return String(value);
}

async function readWorkbook(buffer: Buffer): Promise<ImportSheet[]> {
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
          cells[column - 1] = excelCell(cell.value);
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
  if (info.size > FILE_BYTE_LIMIT) throw new Error("文件超过 64 MB，请拆开后分次导入");
  const buffer = await readFile(path);
  const name = basename(path);
  if (extension === "xlsx") return { name, sheets: await readWorkbook(buffer) };
  const rows = parseDelimited(buffer.toString("utf8"), extension === "tsv" ? "\t" : ",");
  if (rows.length > SHEET_ROW_LIMIT) throw new Error(`文件超过 ${SHEET_ROW_LIMIT} 行`);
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
