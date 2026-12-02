import { useMemo } from "react";
import { useDatabaseStore } from "../../hooks";
import { useRelationContext } from "../../RelationHostContext";
import type { ColumnDef, RowData } from "../../types";
import { primaryColumnOf, relationConfigOf, type RelatedTable } from "../../core/relations";

export interface RelationTargetView {
  targetId: number | undefined;
  table: RelatedTable | undefined;
  /** 目标表已确认不存在 */
  missing: boolean;
  rowById: Map<string, RowData>;
  titleOf(row: RowData): string;
  /** 选择列表里辅助识别的一项：目标表第一个非主列且有值的字段 */
  hintOf(row: RowData): string;
}

/** 关联列在当前实例里的目标表视图；自关联时取实例内的最新行与列 */
export function useRelationTarget(column: ColumnDef): RelationTargetView {
  const { pluginManager } = useRelationContext();
  const targetId = relationConfigOf(column).targetTableId;
  const related = useDatabaseStore(state => state.related);
  const isSelf = targetId !== undefined && targetId === related.selfId;
  const selfRows = useDatabaseStore(state => (isSelf ? state.rows : null));
  const selfColumns = useDatabaseStore(state => (isSelf ? state.columns : null));
  return useMemo(() => {
    const snapshot = targetId === undefined ? undefined : related.tables.get(targetId);
    const table: RelatedTable | undefined =
      isSelf && selfRows && selfColumns
        ? { id: targetId!, title: snapshot?.title ?? "", columns: selfColumns, rows: selfRows }
        : snapshot;
    const primary = table ? primaryColumnOf(table.columns) : undefined;
    const hintColumns = table?.columns.filter(item => item !== primary && !item.hidden) ?? [];
    return {
      targetId,
      table,
      missing: targetId !== undefined && related.missing.has(targetId),
      rowById: new Map((table?.rows ?? []).map(row => [row.id, row])),
      titleOf: row => (primary ? pluginManager.getCellText(row[primary.id], primary) : ""),
      hintOf: row => {
        for (const hint of hintColumns) {
          const text = pluginManager.getCellText(row[hint.id], hint);
          if (text) return text;
        }
        return "";
      },
    };
  }, [targetId, related, isSelf, selfRows, selfColumns, pluginManager]);
}
