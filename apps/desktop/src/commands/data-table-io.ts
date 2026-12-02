import { invoke } from "@/electron";
import type { ExportRequest, ImportFile } from "@tau/database";

/** 选择并读取 CSV、TSV 或 .xlsx；取消时为 null */
export const pickTableFile = (): Promise<ImportFile | null> => invoke("data-table-io:pick-file");

/** 读取给定路径的表格文件（拖入时用） */
export const readTableFile = (path: string): Promise<ImportFile> =>
  invoke("data-table-io:read-file", path);

/** 选保存位置并写出导出的表格 */
export const saveTableExport = (
  request: ExportRequest
): Promise<{ canceled: boolean; filePath?: string }> =>
  invoke("data-table-io:save-export", request);

const TABLE_FILE = /\.(csv|tsv|xlsx)$/i;

/** 拖入的文件：只接受表格文件，其余返回 null */
export async function readDroppedTableFile(file: File): Promise<ImportFile | null> {
  if (!TABLE_FILE.test(file.name)) return null;
  const path = window.electron?.getPathForFile?.(file);
  return path ? readTableFile(path) : null;
}
