import { Editor, Element, Path, Range, Text, Transforms } from "slate";
import { createParagraph, isParagraphElement, type ElementBehaviors } from "@tau/editor/api";

import {
  createColumn,
  isColumnElement,
  isColumnsElement,
  isInsideColumns,
  removeColumn,
  unwrapColumnNodes,
} from "./operations";
import { MAX_COLUMNS, type ColumnElement, type ColumnsElement } from "./types";

const normalizeColumns: ElementBehaviors<ColumnsElement>["normalize"] = (editor, [node, path]) => {
  // 禁止分栏嵌套进分栏：直接展开内层分栏
  if (isInsideColumns(editor, path)) {
    unwrapColumnNodes(editor, path);
    return true;
  }

  const children = Array.isArray(node.children) ? node.children : [];

  if (children.length === 0) {
    Editor.withoutNormalizing(editor, () => {
      Transforms.removeNodes(editor, { at: path });
      Transforms.insertNodes(editor, createParagraph(), { at: path });
    });
    return true;
  }

  const onlyChild: unknown = children[0];
  // 协作/初始化时的裸文本占位退化为空段落
  if (children.length === 1 && Text.isText(onlyChild) && onlyChild.text === "") {
    Editor.withoutNormalizing(editor, () => {
      Transforms.removeNodes(editor, { at: path });
      Transforms.insertNodes(editor, createParagraph(), { at: path });
    });
    return true;
  }

  // 非 column 直接子项：嵌套 columns 展开，其余包进 column
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (isColumnElement(child)) continue;
    const childPath = [...path, i];
    if (isColumnsElement(child)) {
      Transforms.unwrapNodes(editor, { at: childPath });
    } else if (Text.isText(child) || (Element.isElement(child) && editor.isInline(child))) {
      Editor.withoutNormalizing(editor, () => {
        Transforms.wrapNodes(editor, createParagraph(), { at: childPath });
        Transforms.wrapNodes(editor, createColumn([]), { at: childPath });
      });
    } else {
      Transforms.wrapNodes(editor, createColumn([]), { at: childPath });
    }
    return true;
  }

  if (children.length > MAX_COLUMNS) {
    const extra = [...path, MAX_COLUMNS];
    const last = [...path, MAX_COLUMNS - 1];
    const offset = children[MAX_COLUMNS - 1].children.length;
    Editor.withoutNormalizing(editor, () => {
      for (let i = children[MAX_COLUMNS].children.length - 1; i >= 0; i--) {
        Transforms.moveNodes(editor, { at: [...extra, i], to: [...last, offset], voids: true });
      }
      Transforms.removeNodes(editor, { at: extra });
    });
    return true;
  }

  // 仅剩 1 列时自动解包回父级，不留单列空壳
  if (children.length === 1) {
    unwrapColumnNodes(editor, path);
    return true;
  }

  return false;
};

const normalizeColumn: ElementBehaviors<ColumnElement>["normalize"] = (editor, [node, path]) => {
  // 孤儿 column（父级不是 columns）：提升内部块
  if (path.length > 0) {
    const [parent] = Editor.parent(editor, path);
    if (!isColumnsElement(parent)) {
      Transforms.unwrapNodes(editor, { at: path });
      return true;
    }
  }

  const children = Array.isArray(node.children) ? node.children : [];

  // 列内最后一块被拖出或移除后，自动消解空列（由父级 columns 在剩 1 列时自动解包）
  if (
    children.length === 0 ||
    (children.length === 1 && Text.isText(children[0]) && children[0].text === "")
  ) {
    Transforms.removeNodes(editor, { at: path });
    return true;
  }

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const childPath = [...path, i];
    if (Text.isText(child) || (Element.isElement(child) && editor.isInline(child))) {
      Transforms.wrapNodes(editor, createParagraph(), { at: childPath });
      return true;
    }
    if (isColumnsElement(child)) {
      unwrapColumnNodes(editor, childPath);
      return true;
    }
    if (isColumnElement(child)) {
      Transforms.unwrapNodes(editor, { at: childPath });
      return true;
    }
  }

  return false;
};

/**
 * 列边界退格：
 * - 整列仅剩一个空段落且光标在其起点：移除此列，光标回到相邻列末尾；
 * - 位于本列第一个子块起点但列不空：停在列边界，防止 Slate 默认把本列首段误并入前一列。
 */
const deleteBackwardColumn: ElementBehaviors<ColumnElement>["deleteBackward"] = (
  editor,
  [node, path]
) => {
  const { selection } = editor;
  if (!selection || !Range.isCollapsed(selection)) return false;

  const firstChildPath = [...path, 0];
  if (
    !Path.isAncestor(firstChildPath, selection.anchor.path) &&
    !Path.equals(firstChildPath, selection.anchor.path)
  ) {
    return false;
  }

  const firstChild = node.children[0];
  if (!Element.isElement(firstChild)) return false;
  if (!Editor.isStart(editor, selection.anchor, firstChildPath)) return false;

  if (
    node.children.length === 1 &&
    isParagraphElement(firstChild) &&
    Editor.isEmpty(editor, firstChild)
  ) {
    removeColumn(editor, path);
    return true;
  }

  return true;
};

export const columnsBehaviors: ElementBehaviors<ColumnsElement> = {
  normalize: normalizeColumns,
};

export const columnBehaviors: ElementBehaviors<ColumnElement> = {
  normalize: normalizeColumn,
  deleteBackward: deleteBackwardColumn,
};
