import { v4 as uuid } from "uuid";
import type PluginManager from "../PluginManager";
import type { ColumnDef, RowData } from "../types";
import { cloneCellValue } from "./fill";
import { isDerivedFieldType } from "./relations";

/**
 * 克隆行用于「复制行」：
 * - 生成新 row.id，普通字段值深拷贝（主列保持原值不加后缀）
 * - 派生列（公式/引用）不写入，由投影重算
 * - 声明 contentRefs 的字段（如富文本）默认置空，防止与原行共享引用；
 *   若宿主通过 hostPatch 返回深拷贝后的正文/富文本字段，则合并进副本
 */
export function cloneRowsForDuplicate(
  rows: readonly RowData[],
  columns: readonly ColumnDef[],
  plugins: PluginManager,
  hostPatches?: readonly (Partial<RowData> | undefined)[],
  createId: () => string = uuid
): RowData[] {
  return rows.map((source, index) => {
    const copy: RowData = { id: createId() };

    for (const column of columns) {
      if (isDerivedFieldType(column.type)) continue;
      const raw = source[column.id];
      const refs = plugins.getModel(column.type)?.contentRefs?.(raw, column);
      // 未知字段无法证明引用可安全复制，保留原行，只清空副本中的值。
      if (!plugins.hasPlugin(column.type) || (refs && refs.length > 0)) {
        copy[column.id] = null;
      } else {
        copy[column.id] = cloneCellValue(raw ?? null);
      }
    }

    const patch = hostPatches?.[index];
    if (patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key !== "id") copy[key] = value;
      }
    }

    return copy;
  });
}
