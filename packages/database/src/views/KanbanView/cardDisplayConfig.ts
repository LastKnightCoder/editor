import {
  ColumnDef,
  KanbanCardDisplayConfig,
  KanbanCardTemplate,
  KanbanViewConfig,
  TableViewConfig,
  CellValue,
  RowData,
  SelectOption,
} from "../../types";
import { isDerivedFieldType } from "../../core/relations";
import type PluginManager from "../../PluginManager";
import { readMultiSelectOptionIds } from "./grouping";

export function createKanbanMultiSelectContext(column: ColumnDef, value: CellValue) {
  const options = (column.config as { options?: SelectOption[] } | undefined)?.options ?? [];
  const optionMap = new Map(options.map(option => [option.id, option]));
  return { column, value, optionMap, validIds: new Set(optionMap.keys()) };
}

export interface KanbanMultiSelectMembership {
  totalCount: number;
  otherGroups: { columnId: string; title: string; options: SelectOption[] }[];
}

export function resolveKanbanMultiSelectMembership(
  row: RowData,
  contexts: ReturnType<typeof createKanbanMultiSelectContext>[]
): KanbanMultiSelectMembership {
  let totalCount = 1;
  const otherGroups: KanbanMultiSelectMembership["otherGroups"] = [];
  for (const context of contexts) {
    const ids = readMultiSelectOptionIds(row[context.column.id], context.validIds);
    totalCount *= Math.max(ids.length, 1);
    const options = ids
      .filter(id => id !== context.value)
      .flatMap(id => {
        const option = context.optionMap.get(id);
        return option ? [option] : [];
      });
    if (options.length) {
      otherGroups.push({ columnId: context.column.id, title: context.column.title, options });
    }
  }
  return { totalCount, otherGroups };
}

export const DEFAULT_KANBAN_TEMPLATE: KanbanCardTemplate = "task";
export const DEFAULT_SHOW_FIELD_LABELS = false;

const TEMPLATE_DEFAULT_FIELD_LIMIT: Record<KanbanCardTemplate, number> = {
  compact: 0,
  task: 2,
  detail: 4,
};

/** 选项类字段（任务模板的优先展示项）：列 config 带选项数组（单选 / 多选，含扩展选项类字段） */
const isOptionColumn = (column: ColumnDef): boolean =>
  Array.isArray((column.config as { options?: unknown } | undefined | null)?.options);

/**
 * 卡片可内联展示的字段判定：插件声明了 model.toText（值有纯文本口径）。
 * 公式与引用列的值只在投影中派生、不落 store 行，维持排除（与 DatabaseStore 的派生列特判同语义）。
 */
export const createCardFieldPredicate =
  (pluginManager: PluginManager) =>
  (column: ColumnDef): boolean =>
    Boolean(pluginManager.getModel(column.type)) && !isDerivedFieldType(column.type);

export interface ResolveKanbanCardDisplayParams {
  columns: ColumnDef[];
  viewConfig: Pick<TableViewConfig, "columnOrder">;
  kanban?: KanbanViewConfig;
  primaryColumnId?: string;
  groupColumnId?: string;
  /** 完成列判定：由调用方传入字段能力查询（值为布尔的列可作看板「完成」列） */
  isBooleanColumn: (column: ColumnDef) => boolean;
  /** 卡片可展示字段判定：由调用方传入（createCardFieldPredicate(pluginManager)） */
  isCardField: (column: ColumnDef) => boolean;
}

export interface ResolvedKanbanCardDisplay {
  template: KanbanCardTemplate;
  doneColumnId?: string;
  visibleFieldIds: string[];
  showFieldLabels: boolean;
  candidateFields: ColumnDef[];
}

const normalizeTemplate = (template?: KanbanCardDisplayConfig["template"]): KanbanCardTemplate => {
  if (template === "compact" || template === "task" || template === "detail") {
    return template;
  }
  return DEFAULT_KANBAN_TEMPLATE;
};

const getOrderedColumns = (columns: ColumnDef[], columnOrder: string[]): ColumnDef[] => {
  const columnMap = new Map(columns.map(column => [column.id, column]));
  const orderedColumns: ColumnDef[] = [];
  const usedColumnIds = new Set<string>();

  columnOrder.forEach(columnId => {
    const column = columnMap.get(columnId);
    if (!column || usedColumnIds.has(column.id)) return;
    orderedColumns.push(column);
    usedColumnIds.add(column.id);
  });

  columns.forEach(column => {
    if (usedColumnIds.has(column.id)) return;
    orderedColumns.push(column);
  });

  return orderedColumns;
};

const resolveDoneColumnId = (
  orderedColumns: ColumnDef[],
  preferredDoneColumnId: string | undefined,
  isBooleanColumn: (column: ColumnDef) => boolean
): string | undefined => {
  if (preferredDoneColumnId) {
    const doneColumn = orderedColumns.find(
      column => column.id === preferredDoneColumnId && isBooleanColumn(column) && !column.hidden
    );
    if (doneColumn) {
      return doneColumn.id;
    }
  }

  return orderedColumns.find(column => isBooleanColumn(column) && !column.hidden)?.id;
};

/** 任务模板的默认字段把选项类字段（单选 / 多选）排前面 */
const sortByTaskPriority = (columns: ColumnDef[]): ColumnDef[] => {
  const prioritized = columns.filter(isOptionColumn);
  const others = columns.filter(column => !isOptionColumn(column));
  return [...prioritized, ...others];
};

const getTemplateDefaultFieldIds = (
  template: KanbanCardTemplate,
  candidates: ColumnDef[]
): string[] => {
  if (template === "compact") {
    return [];
  }

  const maxCount = TEMPLATE_DEFAULT_FIELD_LIMIT[template];
  const source = template === "task" ? sortByTaskPriority(candidates) : candidates;
  return source.slice(0, maxCount).map(column => column.id);
};

const getCandidateFields = ({
  orderedColumns,
  excludedColumnIds,
  isCardField,
}: {
  orderedColumns: ColumnDef[];
  excludedColumnIds: Set<string>;
  isCardField: (column: ColumnDef) => boolean;
}): ColumnDef[] => {
  return orderedColumns.filter(column => {
    if (column.hidden) return false;
    if (excludedColumnIds.has(column.id)) return false;
    return isCardField(column);
  });
};

const normalizeVisibleFieldIds = (
  inputIds: string[] | undefined,
  candidateFields: ColumnDef[]
): string[] => {
  if (!inputIds || inputIds.length === 0) return [];

  const candidateIds = new Set(candidateFields.map(field => field.id));
  const selectedSet = new Set(inputIds.filter(id => candidateIds.has(id)));
  return candidateFields.map(field => field.id).filter(fieldId => selectedSet.has(fieldId));
};

export const resolveKanbanCardDisplay = ({
  columns,
  viewConfig,
  kanban,
  primaryColumnId,
  groupColumnId,
  isBooleanColumn,
  isCardField,
}: ResolveKanbanCardDisplayParams): ResolvedKanbanCardDisplay => {
  const cardDisplay = kanban?.cardDisplay;
  const template = normalizeTemplate(cardDisplay?.template);
  const orderedColumns = getOrderedColumns(columns, viewConfig.columnOrder || []);
  const doneColumnId = resolveDoneColumnId(
    orderedColumns,
    cardDisplay?.doneColumnId,
    isBooleanColumn
  );

  const excludedColumnIds = new Set<string>();
  if (primaryColumnId) excludedColumnIds.add(primaryColumnId);
  if (groupColumnId) excludedColumnIds.add(groupColumnId);
  if (doneColumnId) excludedColumnIds.add(doneColumnId);

  const candidateFields = getCandidateFields({
    orderedColumns,
    excludedColumnIds,
    isCardField,
  });
  const configuredVisibleFieldIds = normalizeVisibleFieldIds(
    cardDisplay?.visibleFieldIds,
    candidateFields
  );

  const visibleFieldIds =
    template === "compact"
      ? []
      : configuredVisibleFieldIds.length > 0
        ? configuredVisibleFieldIds
        : getTemplateDefaultFieldIds(template, candidateFields);

  return {
    template,
    doneColumnId,
    visibleFieldIds,
    showFieldLabels: cardDisplay?.showFieldLabels ?? DEFAULT_SHOW_FIELD_LABELS,
    candidateFields,
  };
};

export const getTemplateDefaultCardDisplay = ({
  template,
  columns,
  viewConfig,
  groupColumnId,
  primaryColumnId,
  doneColumnId,
  isCardField,
}: {
  template: KanbanCardTemplate;
  columns: ColumnDef[];
  viewConfig: Pick<TableViewConfig, "columnOrder">;
  groupColumnId?: string;
  primaryColumnId?: string;
  doneColumnId?: string;
  isCardField: (column: ColumnDef) => boolean;
}): { template: KanbanCardTemplate; visibleFieldIds: string[] } => {
  const orderedColumns = getOrderedColumns(columns, viewConfig.columnOrder || []);
  const excludedColumnIds = new Set<string>();
  if (primaryColumnId) excludedColumnIds.add(primaryColumnId);
  if (groupColumnId) excludedColumnIds.add(groupColumnId);
  if (doneColumnId) excludedColumnIds.add(doneColumnId);

  const candidateFields = getCandidateFields({
    orderedColumns,
    excludedColumnIds,
    isCardField,
  });
  return {
    template,
    visibleFieldIds: getTemplateDefaultFieldIds(template, candidateFields),
  };
};
