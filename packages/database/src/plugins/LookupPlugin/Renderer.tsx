import React, { memo } from "react";
import type { LookupColumnConfig } from "@tau/shared/database-types";
import type { CellValue, ColumnDef } from "../../types";
import { formatScalar } from "../../core/formula";
import {
  LOOKUP_TYPE,
  RELATION_TYPE,
  isLookupCell,
  lookupConfigOf,
  lookupValueType,
} from "../../core/relations";
import { useDatabaseStore } from "../../hooks";
import { useRelationContext } from "../../RelationHostContext";
import { useDatabaseI18n } from "../../i18n";
import { useRelationTarget } from "../RelationPlugin/useRelationTarget";

const noop = () => {};
const hasValue = (value: CellValue) =>
  value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && !value.length);

/** 引用配置取到的目标字段定义；关联列或目标字段不存在时为 undefined */
export function useLookupTarget(
  config: Partial<LookupColumnConfig>,
  fallback: ColumnDef
): ColumnDef | undefined {
  const relation = useDatabaseStore(state =>
    state.columns.find(item => item.id === config.relationColumnId && item.type === RELATION_TYPE)
  );
  const target = useRelationTarget(relation ?? fallback);
  if (!relation) return undefined;
  const field = target.table?.columns.find(item => item.id === config.targetColumnId);
  return field?.type === LOOKUP_TYPE ? undefined : field;
}

/** 数值结果的展示：计数为整数，其余沿用目标字段的数值格式 */
export function formatLookupNumber(
  value: number,
  column: ColumnDef,
  target: ColumnDef | undefined,
  formatTarget: ((value: number, column: ColumnDef) => string) | undefined
): string {
  const op = lookupConfigOf(column).op;
  const counting =
    op === "countAll" || op === "countNonEmpty" || op === "countEmpty" || op === "unique";
  if (!counting && target && formatTarget) return formatTarget(value, target);
  return formatScalar(value, "number");
}

const Renderer: React.FC<{ value: CellValue; column: ColumnDef; theme: "light" | "dark" }> = memo(
  ({ value, column, theme }) => {
    const { t } = useDatabaseI18n();
    const { pluginManager } = useRelationContext();
    const target = useLookupTarget(lookupConfigOf(column), column);
    if (!isLookupCell(value) || value.error)
      return (
        <div
          className="h-full w-full"
          title={
            isLookupCell(value) && value.error ? t(`relation.issue.${value.error}`) : undefined
          }
        />
      );
    if (lookupValueType(column) === "number") {
      const formatTarget = target ? pluginManager.getPlugin(target.type)?.formatScalar : undefined;
      return (
        <div className="flex h-full w-full items-center justify-end px-2 tabular-nums">
          {typeof value.value === "number"
            ? formatLookupNumber(value.value, column, target, formatTarget)
            : ""}
        </div>
      );
    }
    const TargetRenderer = target ? pluginManager.getPlugin(target.type)?.Renderer : undefined;
    if (!target || !TargetRenderer)
      return (
        <div className="flex h-full w-full items-center overflow-hidden px-2 text-ellipsis whitespace-nowrap">
          {formatScalar(value.value, "text")}
        </div>
      );
    // 原样显示：每个关联行的值用目标字段自己的渲染，压在一行里
    return (
      <div className="flex h-full w-full items-center overflow-hidden">
        {value.values.filter(hasValue).map((item, index) => (
          <div
            key={index}
            className="flex h-full max-w-full flex-none items-center [&>*]:px-1 first:[&>*]:pl-2"
          >
            <TargetRenderer
              value={pluginManager.transformAfterLoad(target.type, item, target.config)}
              column={target}
              theme={theme}
              readonly
              onCellValueChange={noop}
            />
          </div>
        ))}
      </div>
    );
  }
);
Renderer.displayName = "LookupRenderer";

export default Renderer;
