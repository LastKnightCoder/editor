import { createContext, useContext } from "react";
import type { RawCell } from "./core/cells";
import type { ExportCell } from "./core/clipboard";

/** 一张工作表：按行，首行可能是表头 */
export interface ImportSheet {
  name: string;
  rows: RawCell[][];
}

/** 宿主读好的表格文件（CSV 只有一张表） */
export interface ImportFile {
  name: string;
  sheets: ImportSheet[];
}

export type ExportFormat = "csv" | "xlsx";

export interface ExportRequest {
  format: ExportFormat;
  /** 不含扩展名 */
  fileName: string;
  headers: string[];
  rows: ExportCell[][];
}

/**
 * 导入导出的宿主能力：文件的选择、读取与保存由宿主完成，包内只处理表格内容。
 * 成员缺省时对应入口不出现。
 */
export interface DatabaseDataTransferHost {
  /** 选择并读取一个表格文件；用户取消返回 null */
  pickFile?(): Promise<ImportFile | null>;
  /** 读取拖到表格上的文件；不支持的文件返回 null */
  readDroppedFile?(file: File): Promise<ImportFile | null>;
  /** 保存导出的表格 */
  saveExport?(request: ExportRequest): Promise<void>;
  /** 导出文件名用的数据库名 */
  title?: string;
}

export const DataTransferHostContext = createContext<DatabaseDataTransferHost | null>(null);

export const useDataTransferHost = () => useContext(DataTransferHostContext);
