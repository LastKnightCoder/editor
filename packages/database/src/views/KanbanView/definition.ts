import { SquareKanban } from "lucide-react";
import KanbanView from ".";
import OptionsPanel from "./OptionsPanel";
import { groupKanbanRows, isKanbanGroupableColumn } from "./grouping";
import type { DatabaseViewDefinition } from "../types";
import type { KanbanViewConfig } from "../../types";

/** 看板视图：支持按单选 / 多选 / 复选框 / 日期 / 关联 / 公式枚举分组，分组由本视图自带 */
export const kanbanViewDefinition: DatabaseViewDefinition<KanbanViewConfig> = {
  type: "kanban",
  name: "看板",
  icon: SquareKanban,
  Component: KanbanView,
  requiredColumn: {
    capability: "singleOption",
    matchColumn: isKanbanGroupableColumn,
    unavailableReason: "需要至少一个可分组的字段",
    columnLabel: "分组列",
    columnPlaceholder: "选择用于看板分组的字段",
  },
  createOptions: columnId =>
    columnId
      ? {
          groupColumnId: columnId,
          cardDisplay: { template: "task", showFieldLabels: false },
        }
      : undefined,
  OptionsPanel,
  grouping: groupKanbanRows,
};
