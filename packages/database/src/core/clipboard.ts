import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, RowData } from "../types";
import { type RawCell, type CellInput, acceptsCellText, rawToText } from "./cells";
import { isFormulaCell } from "./formula/derive";
import { RELATION_TYPE, isLookupCell, lookupValueType, relationTitlesOf } from "./relations";

/** 导出与复制的一格：Excel 保留数字、布尔与日期类型，其余为文本 */
export type ExportCell = RawCell;

/**
 * 派生行里一格的外部表示：
 * 日期为 YYYY-MM-DD，数字不带千分位，选项与关联写名字。
 */
export function exportCell(row: RowData, column: ColumnDef, plugins: PluginManager): ExportCell {
  const stored = row[column.id];
  if (stored === null || stored === undefined || stored === "") return null;
  const value: CellValue = plugins.transformAfterLoad(column.type, stored, column.config);
  switch (column.type) {
    case "number":
      return typeof value === "number" ? value : null;
    case "star":
      return typeof value === "number" && value > 0 ? value : null;
    case "checkbox":
      return typeof value === "boolean" ? value : null;
    case "date": {
      const start = (value as { start?: unknown }).start;
      return typeof start === "number" ? { date: start } : null;
    }
    case RELATION_TYPE:
      return relationTitlesOf(row, column.id).join("、") || null;
    case "multiSelect":
      return Array.isArray(value)
        ? value
            .map(
              id =>
                (column.config as { options?: { id: string; name: string }[] })?.options?.find(
                  o => o.id === id
                )?.name ?? ""
            )
            .filter(Boolean)
            .join("、") || null
        : null;
  }
  if (isFormulaCell(value) && !isLookupCell(value)) {
    const scalar = value.error ? null : value.value;
    if (typeof scalar === "number" || typeof scalar === "boolean") return scalar;
  }
  if (isLookupCell(value) && !value.error && lookupValueType(column) === "number")
    return typeof value.value === "number" ? value.value : null;
  return plugins.getCellText(value, column) || null;
}

export function exportMatrix(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager
): { headers: string[]; rows: ExportCell[][] } {
  return {
    headers: columns.map(column => column.title),
    rows: rows.map(row => columns.map(column => exportCell(row, column, plugins))),
  };
}

const quoteTsv = (text: string) =>
  /[\t\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
const quoteCsv = (text: string) => (/[,\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!
  );

/** 复制到剪贴板：制表符文本与 HTML 表格，表格软件按行列粘贴 */
interface CopiedTable {
  columns: { type: string; config?: unknown }[];
  values: CellValue[][];
}

export function serializeCells(
  rows: readonly ExportCell[][],
  copied?: CopiedTable
): { text: string; html: string } {
  const text = rows.map(row => row.map(cell => quoteTsv(rawToText(cell))).join("\t")).join("\n");
  const metadata = copied ? ` data-tau-cells="${escapeHtml(JSON.stringify(copied))}"` : "";
  const html = `<table${metadata}>${rows
    .map(
      row =>
        `<tr>${row
          .map(cell => `<td>${escapeHtml(rawToText(cell)).replace(/\n/g, "<br>")}</td>`)
          .join("")}</tr>`
    )
    .join("")}</table>`;
  return { text, html };
}

/** 同时生成外部格式和 Tau 原值；列配置只携带转换所需的数据 */
export function serializeCopiedCells(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  includeHeaders = false
) {
  const copied: CopiedTable = {
    columns: columns.map(column => {
      let config: unknown;
      if (
        column.type === "select" ||
        column.type === "multiSelect" ||
        column.type === "date" ||
        column.type === RELATION_TYPE
      )
        config = column.config;
      return { type: column.type, config };
    }),
    values: rows.map(row =>
      columns.map(column =>
        acceptsCellText({ ...column, readonly: false }, plugins)
          ? row[column.id] == null
            ? null
            : plugins.transformAfterLoad(column.type, row[column.id], column.config)
          : null
      )
    ),
  };
  const data = exportMatrix(rows, columns, plugins);
  if (includeHeaders) copied.values.unshift(data.headers);
  return serializeCells(includeHeaders ? [data.headers, ...data.rows] : data.rows, copied);
}

/** CSV：UTF-8 带 BOM，Excel 直接打开不乱码 */
export function toCsv(headers: readonly string[], rows: readonly ExportCell[][]): string {
  const lines = [headers, ...rows.map(row => row.map(rawToText))].map(row =>
    row.map(quoteCsv).join(",")
  );
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** 制表符文本（Excel / Numbers 复制出来的格式）：引号包裹的格子可含换行与制表符 */
export const parseTsv = (text: string) => parseDelimited(text, "\t");

/** 分隔符文本（CSV / TSV，RFC 4180）：引号包裹的格子可含分隔符、换行与 "" 转义；兼容 BOM 与 CRLF */
export function parseDelimited(
  text: string,
  delimiter: string,
  limits: { maxRows?: number; maxCells?: number } = {}
): string[][] {
  const input = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "");
  if (!input) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let cells = 0;
  const finishField = () => {
    if (++cells > (limits.maxCells ?? Infinity)) throw new Error("表格单元格过多，请拆分后导入");
    row.push(field);
    field = "";
  };
  const finishRow = () => {
    if (rows.length >= (limits.maxRows ?? Infinity))
      throw new Error(`文件超过 ${limits.maxRows} 行`);
    rows.push(row);
    row = [];
  };
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) {
      finishField();
    } else if (char === "\n") {
      finishField();
      finishRow();
    } else field += char;
  }
  finishField();
  finishRow();
  return rows;
}

/** 网页与表格软件复制出的 HTML 表格；没有表格时返回 null */
export function parseHtmlTable(html: string): string[][] | null {
  if (typeof DOMParser === "undefined" || !/<table/i.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const elements = Array.from(table.rows);
  const grid: (string | undefined)[][] = elements.map(() => []);
  let expanded = 0;
  for (const [rowIndex, tr] of elements.entries()) {
    let column = 0;
    for (const cell of Array.from(tr.cells)) {
      while (grid[rowIndex][column] !== undefined) column++;
      cell.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
      const text = (cell.textContent ?? "").replace(/ /g, " ");
      const width = cell.colSpan;
      const height =
        cell.rowSpan === 0
          ? elements.length - rowIndex
          : Math.min(cell.rowSpan, elements.length - rowIndex);
      expanded += width * height;
      if (expanded > 1_000_000) return null;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          if (grid[rowIndex + y][column + x] !== undefined) return null;
          grid[rowIndex + y][column + x] = x === 0 && y === 0 ? text : "";
        }
      column += width;
    }
  }
  const width = grid.reduce((max, row) => Math.max(max, row.length), 0);
  return width
    ? grid.map(row => Array.from({ length: width }, (_, index) => row[index] ?? ""))
    : null;
}

function readCopiedTable(html: string, text: readonly RawCell[][]): CellInput[][] | null {
  const table = new DOMParser().parseFromString(html, "text/html").querySelector("table");
  const attribute = table?.getAttribute("data-tau-cells");
  if (!attribute) return null;
  try {
    const data = JSON.parse(attribute) as CopiedTable;
    if (
      !Array.isArray(data.columns) ||
      !Array.isArray(data.values) ||
      data.values.length !== text.length ||
      data.columns.some(column => !column || typeof column.type !== "string") ||
      data.values.some(
        (row, index) =>
          !Array.isArray(row) ||
          row.length !== data.columns.length ||
          text[index].length !== row.length
      )
    )
      return null;
    return data.values.map((row, y) =>
      row.map((value, x) => ({
        kind: "tau-cell",
        fieldType: data.columns[x].type,
        config: data.columns[x].config,
        value,
        text: text[y][x],
      }))
    );
  } catch {
    return null;
  }
}

/** 剪贴板 → 格子：优先 HTML 表格（保留行列），其次制表符文本 */
export function readClipboard(data: { html?: string; text?: string }): CellInput[][] {
  const fromHtml = data.html ? parseHtmlTable(data.html) : null;
  if (fromHtml) return readCopiedTable(data.html!, fromHtml) ?? fromHtml;
  return data.text ? parseTsv(data.text) : [];
}

/** 富格式写入失败时仍尝试复制纯文本 */
export async function writeClipboard(text: string, html: string): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch (error) {
      console.warn("富格式剪贴板写入失败，改用纯文本:", error);
    }
  }
  await navigator.clipboard.writeText(text);
}
