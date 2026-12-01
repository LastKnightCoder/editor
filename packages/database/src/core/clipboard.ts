import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, RowData } from "../types";
import { type RawCell, rawToText } from "./cells";
import { isFormulaCell } from "./formula/derive";
import { RELATION_TYPE, isLookupCell, lookupValueType, relationTitlesOf } from "./relations";

/** 导出与复制的一格：Excel 保留数字、布尔与日期类型，其余为文本 */
export type ExportCell = RawCell;

/**
 * 派生行里一格的导出值。文本写法能被粘贴与导入原样读回：
 * 日期为 YYYY-MM-DD，数字不带千分位，选项与关联写名字。
 */
export function exportCell(row: RowData, column: ColumnDef, plugins: PluginManager): ExportCell {
  const value: CellValue = row[column.id];
  if (value === null || value === undefined || value === "") return null;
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
            .map(id => (column.config as { options?: { id: string; name: string }[] })?.options?.find(o => o.id === id)?.name ?? "")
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
const quoteCsv = (text: string) =>
  /[,\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

/** 复制到剪贴板：制表符文本与 HTML 表格，表格软件按行列粘贴 */
export function serializeCells(rows: readonly ExportCell[][]): { text: string; html: string } {
  const text = rows.map(row => row.map(cell => quoteTsv(rawToText(cell))).join("\t")).join("\n");
  const html = `<table>${rows
    .map(
      row =>
        `<tr>${row
          .map(cell => `<td>${escapeHtml(rawToText(cell)).replace(/\n/g, "<br>")}</td>`)
          .join("")}</tr>`
    )
    .join("")}</table>`;
  return { text, html };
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
export function parseDelimited(text: string, delimiter: string): string[][] {
  const input = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (!input) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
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
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

/** 网页与表格软件复制出的 HTML 表格；没有表格时返回 null */
export function parseHtmlTable(html: string): string[][] | null {
  if (typeof DOMParser === "undefined" || !/<table/i.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const rows: string[][] = [];
  for (const tr of Array.from(table.querySelectorAll("tr"))) {
    const cells: string[] = [];
    for (const cell of Array.from(tr.querySelectorAll("td,th"))) {
      cell.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
      const text = (cell.textContent ?? "").replace(/ /g, " ").trim();
      const span = Math.max(1, Number(cell.getAttribute("colspan")) || 1);
      cells.push(text, ...Array.from({ length: span - 1 }, () => ""));
    }
    if (cells.length) rows.push(cells);
  }
  return rows.length ? rows : null;
}

/** 剪贴板 → 格子：优先 HTML 表格（保留行列），其次制表符文本 */
export function readClipboard(data: { html?: string; text?: string }): RawCell[][] {
  const fromHtml = data.html ? parseHtmlTable(data.html) : null;
  if (fromHtml) return fromHtml;
  return data.text ? parseTsv(data.text) : [];
}
