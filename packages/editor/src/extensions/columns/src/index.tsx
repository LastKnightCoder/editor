import { Editor, Element } from "slate";
import "./augmentations";
import { defineElement, defineExtension } from "@tau/editor/api";

import { MAX_COLUMNS, type ColumnElement, type ColumnsElement } from "./types";
import Columns from "./components/Columns";
import Column from "./components/Column";
import { withColumnEditing } from "./editing";
import blockPanelItems from "./blockPanelItems";
import { columnBehaviors, columnsBehaviors } from "./behaviors";
import { columnsSideDropHandler, isInsideColumns } from "./operations";
import { columnsCommands, columnsMenuItems } from "./utils/menu";

const columnsExtension = defineExtension({
  id: "tau.columns",
  plugins: [withColumnEditing],
  elements: [
    defineElement<ColumnsElement>({
      type: "columns",
      dataVersion: 1,
      needsSharedStructureRepair: (editor, [group, path]) =>
        group.children.length < 2 ||
        group.children.length > MAX_COLUMNS ||
        group.children.some(child => child.type !== "column") ||
        isInsideColumns(editor, path),
      kind: "block",
      isEmpty: (element, context) => element.children.every(context.isEmpty),
      render: Columns,
      // 自身不叠竞争手柄，只允许子块参与拖拽并拦截分栏嵌套
      drag: {
        self: false,
        children: true,
        accepts: dragElement => dragElement.type !== "columns" && dragElement.type !== "column",
      },
      behaviors: columnsBehaviors,
      copy: ({ fullySelected }) => (fullySelected ? "keep" : "unwrap"),
    }),
  ],
  blockPanel: blockPanelItems,
  sideDrop: [columnsSideDropHandler],
});

const columnExtension = defineExtension({
  id: "tau.column",
  elements: [
    defineElement<ColumnElement>({
      type: "column",
      dataVersion: 1,
      needsSharedStructureRepair: (editor, [column, path]) =>
        Editor.parent(editor, path)[0].type !== "columns" ||
        !column.children.length ||
        column.children.some(
          child =>
            !Element.isElement(child) ||
            editor.isInline(child) ||
            child.type === "columns" ||
            child.type === "column"
        ),
      kind: "block",
      isolateBlockNavigation: true,
      isEmpty: (element, context) => element.children.every(context.isEmpty),
      render: Column,
      behaviors: columnBehaviors,
      copy: ({ fullySelected }) => (fullySelected ? "keep" : "unwrap"),
    }),
  ],
});

/** 不注册元素，向顶层块与列内块的已有 ⋮⋮ 手柄菜单贡献分栏操作（按 when 精准限定）。 */
const columnsMenuExtension = defineExtension({
  id: "tau.columns-menu",
  commands: columnsCommands,
  menu: columnsMenuItems,
});

export { columnExtension, columnsMenuExtension };
export default columnsExtension;

export const columnsExtensions = [columnsExtension, columnExtension, columnsMenuExtension] as const;

export type { ColumnsElement, ColumnElement } from "./types";
export { MAX_COLUMNS, MIN_COLUMN_RATIO, normalizeColumnWeight } from "./types";
export {
  insertColumns,
  splitBlockIntoColumns,
  addColumn,
  removeColumn,
  equalizeColumns,
  unwrapColumns,
  resizeAdjacentColumns,
  columnsSideDropHandler,
} from "./operations";
