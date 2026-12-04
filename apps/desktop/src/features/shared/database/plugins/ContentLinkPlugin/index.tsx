import React from "react";
import { Link2 } from "lucide-react";
import type { CellFilterDefinition, CellPlugin, CellValue, ColumnDef } from "@tau/database";
import { resolveContentLinkDisplayTitle } from "../../ContentLinkHostContext";
import { sharedDatabaseTranslator } from "../../i18n";
import ConfigPanel from "./ConfigPanel";
import { ContentLinkPicker } from "./ContentLinkPicker";
import DetailRenderer from "./DetailRenderer";
import Editor from "./Editor";
import {
  CONTENT_LINK_TYPE,
  contentLinkFieldModel,
  contentLinkKey,
  mergeContentLinkItems,
  normalizeContentLinkItems,
} from "./model";
import Renderer from "./Renderer";
import type { ContentLinkColumnConfig } from "./types";

const titlesOfCell = (value: CellValue): string[] =>
  normalizeContentLinkItems(value)
    .map(item => resolveContentLinkDisplayTitle(item))
    .filter(Boolean);

const FILTERS: CellFilterDefinition<ContentLinkColumnConfig>[] = [
  {
    operator: "包含任一",
    get label() {
      return sharedDatabaseTranslator.t("contentLink.filter.containsAny");
    },
    requiresValue: true,
    filter: (filterValue, row, column) => {
      const items = normalizeContentLinkItems(row[column.id]);
      if (typeof filterValue === "string") {
        const kw = filterValue.trim().toLowerCase();
        if (!kw) return true;
        return titlesOfCell(items).some(title => title.toLowerCase().includes(kw));
      }
      const targets = normalizeContentLinkItems(filterValue).map(contentLinkKey);
      if (targets.length === 0) return false;
      const keys = new Set(items.map(contentLinkKey));
      return targets.some(key => keys.has(key));
    },
  },
  {
    operator: "为空",
    get label() {
      return sharedDatabaseTranslator.t("contentLink.filter.isEmpty");
    },
    filter: (_value, row, column) => normalizeContentLinkItems(row[column.id]).length === 0,
  },
  {
    operator: "不为空",
    get label() {
      return sharedDatabaseTranslator.t("contentLink.filter.isNotEmpty");
    },
    filter: (_value, row, column) => normalizeContentLinkItems(row[column.id]).length > 0,
  },
];

const BatchEditor: React.FC<{
  column: ColumnDef<ContentLinkColumnConfig>;
  value: CellValue;
  onChange: (value: CellValue) => void;
  onEscape: () => void;
}> = ({ column, value, onChange, onEscape }) => (
  <ContentLinkPicker
    column={column}
    value={normalizeContentLinkItems(value)}
    onChange={onChange}
    onClose={() => undefined}
    onEscape={onEscape}
  />
);

/**
 * 关联内容字段（桌面宿主扩展）：把数据库行关联到卡片、文章、项目文档、白板、PDF 与日记，
 * 并经索引库反向出现在对方的「脉络 › 被使用」分区。
 */
const ContentLinkPlugin: CellPlugin<ContentLinkColumnConfig> = {
  type: CONTENT_LINK_TYPE,
  get name() {
    return sharedDatabaseTranslator.t("contentLink.name");
  },
  category: "computed",
  editable: true,
  model: contentLinkFieldModel,
  Icon: ({ className }) => <Link2 className={className} />,
  Renderer,
  Editor,
  DetailRenderer,
  ConfigPanel,
  batchEdit: {
    defaultValue: () => [],
    canSubmit: draft => normalizeContentLinkItems(draft).length > 0,
    supportsAppendRemove: config => config?.limit !== "one",
    merge: (current, incoming, mode, config) =>
      mergeContentLinkItems(current, incoming, mode, config?.limit),
    Editor: BatchEditor,
  },
  beforeSave: (value, config) => normalizeContentLinkItems(value, config?.limit),
  afterLoad: value => normalizeContentLinkItems(value),
  filters: FILTERS,
  search: (searchValue, cellValue) => {
    const kw = searchValue.trim().toLowerCase();
    if (!kw) return false;
    return titlesOfCell(cellValue).some(title => title.toLowerCase().includes(kw));
  },
  sort: ({ rowA, rowB, column, direction }) => {
    const a = titlesOfCell(rowA[column.id]).join("、");
    const b = titlesOfCell(rowB[column.id]).join("、");
    if (!a || !b) return !a === !b ? 0 : !a ? 1 : -1;
    return a.localeCompare(b, "zh-CN") * (direction === "asc" ? 1 : -1);
  },
  getGroupKey: (row, column) => titlesOfCell(row[column.id]).join("、"),
};

export default ContentLinkPlugin;
