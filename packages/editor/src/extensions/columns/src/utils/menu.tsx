import {
  AlignHorizontalJustifyCenter,
  Columns2,
  PanelLeft,
  PanelRight,
  Trash2,
  UnfoldVertical,
} from "lucide-react";
import { getCommandElementPath, type EditorCommand, type EditorMenuEntry } from "@tau/editor/api";

import { menuText } from "../../../../menu-i18n";
import {
  addColumn,
  equalizeColumns,
  findAncestorColumn,
  isColumnElement,
  isColumnsElement,
  removeColumn,
  splitBlockIntoColumns,
  unwrapColumns,
} from "../operations";
import { MAX_COLUMNS, normalizeColumnWeight } from "../types";

export const columnsCommands: EditorCommand[] = [
  {
    id: "tau.columns.split-right",
    title: "右侧加一列",
    run: (editor, ctx) => {
      const path = getCommandElementPath(editor, ctx);
      if (!path) return;
      splitBlockIntoColumns(editor, path, "right");
    },
  },
  {
    id: "tau.columns.add-left",
    title: "左侧插入一列",
    run: (editor, ctx) => {
      const path = getCommandElementPath(editor, ctx);
      if (!path) return;
      const found = findAncestorColumn(editor, path);
      if (!found) return;
      addColumn(editor, found.columnsPath, found.columnIndex, true);
    },
  },
  {
    id: "tau.columns.add-right",
    title: "右侧插入一列",
    run: (editor, ctx) => {
      const path = getCommandElementPath(editor, ctx);
      if (!path) return;
      const found = findAncestorColumn(editor, path);
      if (!found) return;
      addColumn(editor, found.columnsPath, found.columnIndex + 1, true);
    },
  },
  {
    id: "tau.columns.equalize",
    title: "均分列宽",
    run: (editor, ctx) => {
      const path = getCommandElementPath(editor, ctx);
      if (!path) return;
      const found = findAncestorColumn(editor, path);
      if (!found) return;
      equalizeColumns(editor, found.columnsPath);
    },
  },
  {
    id: "tau.columns.unwrap",
    title: "取消分栏",
    run: (editor, ctx) => {
      const path = getCommandElementPath(editor, ctx);
      if (!path) return;
      const found = findAncestorColumn(editor, path);
      if (!found) return;
      unwrapColumns(editor, found.columnsPath);
    },
  },
  {
    id: "tau.columns.remove-column",
    title: "删除此列",
    run: (editor, ctx) => {
      const path = getCommandElementPath(editor, ctx);
      if (!path) return;
      const found = findAncestorColumn(editor, path);
      if (!found) return;
      removeColumn(editor, found.columnPath);
    },
  },
];

export const columnsMenuItems: EditorMenuEntry[] = [
  {
    id: "tau.columns.split-right",
    title: menuText("menu.columnsSplitRight"),
    icon: <Columns2 size={16} />,
    command: "tau.columns.split-right",
    group: "columns",
    order: 10,
    when: ctx =>
      ctx.path.length === 1 && !isColumnsElement(ctx.element) && !isColumnElement(ctx.element),
  },
  {
    id: "tau.columns.submenu",
    title: menuText("menu.columns"),
    icon: <Columns2 size={16} />,
    group: "columns",
    order: 10,
    when: ctx => findAncestorColumn(ctx.editor, ctx.path) !== null,
    children: [
      {
        id: "tau.columns.add-left",
        title: menuText("menu.columnsAddLeft"),
        icon: <PanelLeft size={16} />,
        command: "tau.columns.add-left",
        order: 10,
        disabled: ctx => {
          const found = findAncestorColumn(ctx.editor, ctx.path);
          return !found || found.columns.children.length >= MAX_COLUMNS;
        },
      },
      {
        id: "tau.columns.add-right",
        title: menuText("menu.columnsAddRight"),
        icon: <PanelRight size={16} />,
        command: "tau.columns.add-right",
        order: 20,
        disabled: ctx => {
          const found = findAncestorColumn(ctx.editor, ctx.path);
          return !found || found.columns.children.length >= MAX_COLUMNS;
        },
      },
      {
        id: "tau.columns.equalize",
        title: menuText("menu.columnsEqualize"),
        icon: <AlignHorizontalJustifyCenter size={16} />,
        command: "tau.columns.equalize",
        order: 30,
        disabled: ctx => {
          const found = findAncestorColumn(ctx.editor, ctx.path);
          if (!found) return true;
          const first = normalizeColumnWeight(found.columns.children[0]?.weight);
          return found.columns.children.every(
            col => Math.abs(normalizeColumnWeight(col.weight) - first) <= 0.01
          );
        },
      },
      {
        id: "tau.columns.unwrap",
        title: menuText("menu.columnsUnwrap"),
        icon: <UnfoldVertical size={16} />,
        command: "tau.columns.unwrap",
        order: 40,
      },
      {
        id: "tau.columns.remove-column",
        title: menuText("menu.columnsRemove"),
        icon: <Trash2 size={16} />,
        command: "tau.columns.remove-column",
        order: 50,
        danger: true,
      },
    ],
  },
];
