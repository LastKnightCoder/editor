import { Workflow } from "lucide-react";
import type { RelationColumnConfig } from "@tau/shared/database-types";
import type { CellFilterDefinition, CellPlugin } from "../../types";
import { relationIdsOf, relationTitlesOf } from "../../core/relations";
import { relationFieldModel } from "./model";
import Renderer from "./Renderer";
import Editor from "./Editor";
import RelationDetail from "./RelationDetail";
import RelationConfigPanel, { validateRelationConfig } from "./ConfigPanel";

const titlesText = (titles: readonly string[]) => titles.join("、");

const FILTERS: CellFilterDefinition<RelationColumnConfig>[] = [
  {
    operator: "包含任一",
    label: "包含任一",
    requiresValue: true,
    filter: (filterValue, row, column) => {
      const targets = relationIdsOf(filterValue);
      const ids = relationIdsOf(row[column.id]);
      return targets.length > 0 && targets.some(id => ids.includes(id));
    },
  },
  {
    operator: "为空",
    label: "为空",
    filter: (_value, row, column) => relationTitlesOf(row, column.id).length === 0,
  },
  {
    operator: "不为空",
    label: "不为空",
    filter: (_value, row, column) => relationTitlesOf(row, column.id).length > 0,
  },
];

/**
 * 关联列：值为目标表行 id；目标行标题由投影派生（core/relations），
 * 搜索、筛选、排序与分组按标题工作，指向已删除行的 id 不计入。
 */
const RelationPlugin: CellPlugin<RelationColumnConfig> = {
  type: relationFieldModel.type,
  name: "关联",
  editable: true,
  model: relationFieldModel,
  Renderer,
  Editor,
  DetailRenderer: RelationDetail,
  Icon: ({ className }) => <Workflow className={className} />,
  ConfigPanel: RelationConfigPanel,
  validateConfig: validateRelationConfig,
  beforeSave: (value, config) => {
    const ids = relationIdsOf(value);
    return config?.limit === "one" ? ids.slice(0, 1) : ids;
  },
  afterLoad: value => relationIdsOf(value),
  filters: FILTERS,
  search: (searchValue, _cellValue, column, row) =>
    Boolean(searchValue) &&
    relationTitlesOf(row, column.id).some(title =>
      title.toLowerCase().includes(searchValue.toLowerCase())
    ),
  sort: ({ rowA, rowB, column, direction }) => {
    const a = titlesText(relationTitlesOf(rowA, column.id));
    const b = titlesText(relationTitlesOf(rowB, column.id));
    if (!a || !b) return !a === !b ? 0 : !a ? 1 : -1;
    return a.localeCompare(b, "zh-CN") * (direction === "asc" ? 1 : -1);
  },
  getGroupKey: (row, column) => titlesText(relationTitlesOf(row, column.id)),
};

export default RelationPlugin;
