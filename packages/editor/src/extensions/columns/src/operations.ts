import { Editor, Element, Node, Path, Transforms, type Descendant, type PathRef } from "slate";
import { ReactEditor } from "slate-react";
import {
  createParagraph,
  setOrInsertNode,
  canSetOrInsertNode,
  withNewUndoStep,
  type BlockDropSide,
  type BlockSideDropContext,
  type BlockSideDropHandler,
} from "@tau/editor/api";

import {
  MAX_COLUMNS,
  normalizeColumnWeight,
  roundColumnWeight,
  type ColumnElement,
  type ColumnsElement,
} from "./types";

export const isColumnsElement = (node: unknown): node is ColumnsElement =>
  Element.isElement(node) && node.type === "columns";

export const isColumnElement = (node: unknown): node is ColumnElement =>
  Element.isElement(node) && node.type === "column";

export function createColumn(children?: Descendant[], weight?: number): ColumnElement {
  const column: ColumnElement = {
    type: "column",
    children: children?.length ? children : [createParagraph()],
  };
  if (weight !== undefined && Math.abs(weight - 1) > 0.01) {
    column.weight = roundColumnWeight(weight);
  }
  return column;
}

export function createColumns(count = 2): ColumnsElement {
  const safeCount = Math.min(MAX_COLUMNS, Math.max(2, Math.floor(count)));
  return {
    type: "columns",
    children: Array.from({ length: safeCount }, () => createColumn()),
  };
}

export function findAncestorColumn(
  editor: Editor,
  path: Path
): {
  columns: ColumnsElement;
  columnsPath: Path;
  column: ColumnElement;
  columnPath: Path;
  columnIndex: number;
} | null {
  for (let current = Path.parent(path); current.length > 0; current = Path.parent(current)) {
    const node = Node.has(editor, current) ? Node.get(editor, current) : null;
    if (!isColumnElement(node)) continue;
    const parentPath = Path.parent(current);
    const parent =
      parentPath.length > 0 && Node.has(editor, parentPath) ? Node.get(editor, parentPath) : null;
    if (!isColumnsElement(parent)) return null;
    return {
      columns: parent,
      columnsPath: parentPath,
      column: node,
      columnPath: current,
      columnIndex: current[current.length - 1],
    };
  }
  return null;
}

export function isInsideColumns(editor: Editor, path?: Path | null): boolean {
  const target = path ?? editor.selection?.anchor.path;
  if (!target) return false;
  return findAncestorColumn(editor, target) !== null;
}

function averageWeight(columns: ColumnsElement): number {
  return roundColumnWeight(
    columns.children.reduce((sum, col) => sum + normalizeColumnWeight(col.weight), 0) /
      columns.children.length
  );
}

function changeColumns(editor: Editor, run: () => void) {
  withNewUndoStep(editor, () => Editor.withoutNormalizing(editor, run), { isolate: true });
}

export function insertColumns(editor: Editor, count = 2) {
  if (!editor.selection || ReactEditor.isReadOnly(editor)) return;
  if (isInsideColumns(editor, editor.selection.anchor.path)) return;
  if (!canSetOrInsertNode(editor)) return;
  let path: Path | undefined;
  changeColumns(editor, () => {
    path = setOrInsertNode(editor, createColumns(count), { select: true });
  });
  return path;
}

/** 把顶层块转为双栏，原块保留身份（collabId），在指定侧补空列并聚焦新列。 */
export function splitBlockIntoColumns(
  editor: Editor,
  blockPath: Path,
  side: BlockDropSide = "right"
) {
  if (blockPath.length !== 1 || !Node.has(editor, blockPath)) return;
  const targetNode = Node.get(editor, blockPath);
  if (!Element.isElement(targetNode) || isColumnsElement(targetNode) || isColumnElement(targetNode))
    return;

  const blockRef = Editor.pathRef(editor, blockPath);
  const insertAt = Path.next(blockPath);
  const refs: { emptyCol: PathRef | null } = { emptyCol: null };
  try {
    changeColumns(editor, () => {
      Transforms.insertNodes(editor, createColumns(2), { at: insertAt });
      const keepColIndex = side === "right" ? 0 : 1;
      const emptyColIndex = side === "right" ? 1 : 0;
      const keepColRef = Editor.pathRef(editor, [...insertAt, keepColIndex]);
      refs.emptyCol = Editor.pathRef(editor, [...insertAt, emptyColIndex]);
      try {
        const currentBlockPath = blockRef.current;
        if (!currentBlockPath || !keepColRef.current) return;
        Transforms.moveNodes(editor, {
          at: currentBlockPath,
          to: [...keepColRef.current, 0],
          voids: true,
        });
        // 移除占位空段，原块直接占据该列
        if (keepColRef.current) {
          Transforms.removeNodes(editor, { at: [...keepColRef.current, 1] });
        }
      } finally {
        keepColRef.unref();
      }
    });
    const focusPath = refs.emptyCol?.current;
    if (focusPath && Node.has(editor, focusPath)) {
      Transforms.select(editor, Editor.start(editor, focusPath));
    }
  } finally {
    blockRef.unref();
    refs.emptyCol?.unref();
  }
}

export function addColumn(editor: Editor, columnsPath: Path, atIndex: number, selectNew = true) {
  if (!Node.has(editor, columnsPath)) return;
  const columns = Node.get(editor, columnsPath);
  if (!isColumnsElement(columns) || columns.children.length >= MAX_COLUMNS) return;
  const clamped = Math.max(0, Math.min(columns.children.length, atIndex));
  const insertPath = [...columnsPath, clamped];
  changeColumns(editor, () =>
    Transforms.insertNodes(editor, createColumn(undefined, averageWeight(columns)), {
      at: insertPath,
    })
  );
  if (selectNew && Node.has(editor, insertPath)) {
    Transforms.select(editor, Editor.start(editor, insertPath));
  }
}

export function removeColumn(editor: Editor, columnPath: Path) {
  if (columnPath.length < 2 || !Node.has(editor, columnPath)) return;
  const columnsPath = Path.parent(columnPath);
  const columns = Node.get(editor, columnsPath);
  if (!isColumnsElement(columns)) return;

  const colIndex = columnPath[columnPath.length - 1];
  const adjacentIndex = colIndex > 0 ? colIndex - 1 : colIndex + 1;
  const adjacentPath =
    adjacentIndex >= 0 && adjacentIndex < columns.children.length
      ? [...columnsPath, adjacentIndex]
      : null;
  const focus = adjacentPath ? Editor.pointRef(editor, Editor.end(editor, adjacentPath)) : null;
  try {
    changeColumns(editor, () => Transforms.removeNodes(editor, { at: columnPath }));
    if (focus?.current) Transforms.select(editor, focus.current);
  } finally {
    focus?.unref();
  }
}

export function equalizeColumns(editor: Editor, columnsPath: Path) {
  if (!Node.has(editor, columnsPath)) return;
  const columns = Node.get(editor, columnsPath);
  if (!isColumnsElement(columns)) return;
  changeColumns(editor, () => {
    columns.children.forEach((col, index) => {
      if (col.weight !== undefined) {
        Transforms.unsetNodes(editor, "weight", { at: [...columnsPath, index] });
      }
    });
  });
}

export function unwrapColumns(editor: Editor, columnsPath: Path) {
  changeColumns(editor, () => unwrapColumnNodes(editor, columnsPath));
}

export function unwrapColumnNodes(editor: Editor, columnsPath: Path) {
  if (!Node.has(editor, columnsPath)) return;
  const columns = Node.get(editor, columnsPath);
  if (!isColumnsElement(columns)) return;
  Editor.withoutNormalizing(editor, () => {
    for (let i = columns.children.length - 1; i >= 0; i--) {
      Transforms.unwrapNodes(editor, { at: [...columnsPath, i] });
    }
    Transforms.unwrapNodes(editor, { at: columnsPath });
  });
}

export function resizeAdjacentColumns(
  editor: Editor,
  columnsPath: Path,
  leftIndex: number,
  leftWeight: number,
  rightWeight: number
) {
  if (!Node.has(editor, columnsPath)) return;
  const columns = Node.get(editor, columnsPath);
  if (!isColumnsElement(columns)) return;
  if (leftIndex < 0 || leftIndex + 1 >= columns.children.length) return;
  const roundedLeft = roundColumnWeight(leftWeight);
  const roundedRight = roundColumnWeight(rightWeight);
  if (roundedLeft <= 0 || roundedRight <= 0) return;
  changeColumns(editor, () => {
    Transforms.setNodes(editor, { weight: roundedLeft }, { at: [...columnsPath, leftIndex] });
    Transforms.setNodes(editor, { weight: roundedRight }, { at: [...columnsPath, leftIndex + 1] });
  });
}

/** 块左右边缘拖放处理器：顶层块拼双栏，列内块插入新列（移动原节点保留 collabId）。 */
export const columnsSideDropHandler: BlockSideDropHandler = {
  canDrop(ctx: BlockSideDropContext): boolean {
    const { editor, dragElement, dragPath, dropElement, dropPath } = ctx;
    if (isColumnsElement(dragElement) || isColumnElement(dragElement)) return false;
    if (isColumnsElement(dropElement) || isColumnElement(dropElement)) return false;
    if (Path.equals(dragPath, dropPath) || Path.isAncestor(dragPath, dropPath)) return false;

    const dropCol = findAncestorColumn(editor, dropPath);
    if (dropCol) {
      // 仅直接列内子块参与左右加列，避免列内嵌套列表/表格内部误触发
      if (dropPath.length !== dropCol.columnPath.length + 1) return false;
      const dragCol = findAncestorColumn(editor, dragPath);
      if (dragCol && Path.equals(dragCol.columnPath, dropCol.columnPath)) {
        // 同列内只有这一块时，向自身左右边缘拖无意义
        if (dragCol.column.children.length <= 1) return false;
      }
      const sameGroupWillDissolve =
        dragCol !== null &&
        Path.equals(dragCol.columnsPath, dropCol.columnsPath) &&
        dragCol.column.children.length === 1 &&
        Path.equals(Path.parent(dragPath), dragCol.columnPath);
      if (!sameGroupWillDissolve && dropCol.columns.children.length >= MAX_COLUMNS) return false;
      return true;
    }

    // 仅顶层块支持左右边缘直接拼双栏
    return dropPath.length === 1;
  },

  drop(ctx: BlockSideDropContext): boolean {
    if (!columnsSideDropHandler.canDrop(ctx)) return false;
    const { editor, dragPath, dropPath, side } = ctx;
    const dropCol = findAncestorColumn(editor, dropPath);

    if (dropCol) {
      const dragRef = Editor.pathRef(editor, dragPath);
      const colRef = Editor.pathRef(editor, dropCol.columnPath);
      const columnsRef = Editor.pathRef(editor, dropCol.columnsPath);
      try {
        changeColumns(editor, () => {
          const currentColPath = colRef.current;
          const currentColumnsPath = columnsRef.current;
          if (!currentColPath || !currentColumnsPath) return;
          const columns = Node.get(editor, currentColumnsPath);
          if (!isColumnsElement(columns)) return;

          const colIndex = currentColPath[currentColPath.length - 1];
          const insertIndex = side === "left" ? colIndex : colIndex + 1;
          const newColPath = [...currentColumnsPath, insertIndex];
          Transforms.insertNodes(editor, createColumn(undefined, averageWeight(columns)), {
            at: newColPath,
          });
          const newColRef = Editor.pathRef(editor, newColPath);
          try {
            const srcPath = dragRef.current;
            if (!srcPath || !newColRef.current) return;
            Transforms.moveNodes(editor, {
              at: srcPath,
              to: [...newColRef.current, 0],
              voids: true,
            });
            if (newColRef.current) {
              Transforms.removeNodes(editor, { at: [...newColRef.current, 1] });
            }
          } finally {
            newColRef.unref();
          }
        });
      } finally {
        dragRef.unref();
        colRef.unref();
        columnsRef.unref();
      }
      return true;
    }

    // 顶层块左右边缘落点：把目标块与拖入块组合成双栏，双向保留原节点身份
    const dragRef = Editor.pathRef(editor, dragPath);
    const dropRef = Editor.pathRef(editor, dropPath);
    try {
      changeColumns(editor, () => {
        const insertAt = Path.next(dropPath);
        Transforms.insertNodes(editor, createColumns(2), { at: insertAt });
        const leftColRef = Editor.pathRef(editor, [...insertAt, 0]);
        const rightColRef = Editor.pathRef(editor, [...insertAt, 1]);
        try {
          const firstRef = side === "left" ? dragRef : dropRef;
          const secondRef = side === "left" ? dropRef : dragRef;
          if (firstRef.current && leftColRef.current) {
            Transforms.moveNodes(editor, {
              at: firstRef.current,
              to: [...leftColRef.current, 0],
              voids: true,
            });
            if (leftColRef.current) {
              Transforms.removeNodes(editor, { at: [...leftColRef.current, 1] });
            }
          }
          if (secondRef.current && rightColRef.current) {
            Transforms.moveNodes(editor, {
              at: secondRef.current,
              to: [...rightColRef.current, 0],
              voids: true,
            });
            if (rightColRef.current) {
              Transforms.removeNodes(editor, { at: [...rightColRef.current, 1] });
            }
          }
        } finally {
          leftColRef.unref();
          rightColRef.unref();
        }
      });
    } finally {
      dragRef.unref();
      dropRef.unref();
    }
    return true;
  },
};
