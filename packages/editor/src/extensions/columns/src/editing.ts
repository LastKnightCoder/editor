import { Editor, Element, Path, Point, Range, Transforms } from "slate";
import { createParagraph, isParagraphElement, withNewUndoStep } from "@tau/editor/api";
import { findAncestorColumn, isColumnsElement } from "./operations";

function crossesColumnEdge(editor: Editor, point: Point, reverse: boolean) {
  const column = findAncestorColumn(editor, point.path);
  if (column && !(reverse ? Editor.isStart : Editor.isEnd)(editor, point, column.columnPath))
    return false;
  const adjacent = reverse ? Editor.before(editor, point) : Editor.after(editor, point);
  if (!adjacent) return false;
  const next = findAncestorColumn(editor, adjacent.path);
  return column || next
    ? !(column && next && Path.equals(column.columnPath, next.columnPath))
    : false;
}

export function withColumnEditing(editor: Editor): Editor {
  const { delete: remove, insertFragment } = editor;
  editor.delete = options => {
    const at = options?.at ?? editor.selection;
    if (!Range.isRange(at)) return remove(options);
    if (Range.isCollapsed(at)) {
      if (!options?.at && crossesColumnEdge(editor, at.anchor, !!options?.reverse)) return;
      return remove(options);
    }
    const [start, end] = Range.edges(at);
    const first = findAncestorColumn(editor, start.path),
      last = findAncestorColumn(editor, end.path);
    if ((!first && !last) || (first && last && Path.equals(first.columnPath, last.columnPath)))
      return remove(options);
    // 整块移除，首尾块只删交集。跨容器时不能让 Slate 把未选的后缀并到起点。
    const entries = Array.from(
      Editor.nodes(editor, {
        at,
        mode: "highest",
        match: (node, path) => {
          if (!Element.isElement(node) || !Editor.isBlock(editor, node)) return false;
          const [from, to] = Editor.edges(editor, path);
          return (
            (Point.compare(start, from) <= 0 && Point.compare(end, to) >= 0) ||
            editor.isVoid(node) ||
            Editor.hasInlines(editor, node)
          );
        },
      })
    );
    const caret = Editor.pointRef(editor, start);
    try {
      withNewUndoStep(
        editor,
        () =>
          Editor.withoutNormalizing(editor, () => {
            for (const [, path] of entries.reverse()) {
              const block = Editor.range(editor, path);
              const intersection = Range.intersection(at, block);
              if (!intersection) continue;
              if (Range.equals(block, intersection))
                Transforms.removeNodes(editor, { at: path, voids: true });
              else if (Range.isExpanded(intersection)) remove({ ...options, at: intersection });
            }
            if (!options?.at && caret.current) Transforms.select(editor, caret.current);
          }),
        { isolate: true }
      );
    } finally {
      caret.unref();
    }
  };
  editor.insertFragment = (fragment, options) => {
    const at = options?.at ?? editor.selection;
    if (!at || !fragment.some(isColumnsElement)) return insertFragment(fragment, options);
    const range = Editor.range(editor, at);
    const paragraph = Editor.above<Element>(editor, {
      at: Range.start(range),
      match: isParagraphElement,
    });
    if (
      !paragraph ||
      Editor.void(editor, { at: range }) ||
      (Range.isCollapsed(range) && Editor.isEmpty(editor, paragraph[0]))
    )
      return insertFragment(fragment, options);
    // 在独立段落落点粘贴，保留既有片段管线（任务身份、契约校验等）。
    withNewUndoStep(
      editor,
      () =>
        Editor.withoutNormalizing(editor, () => {
          Transforms.insertNodes(editor, createParagraph(), { at: range, select: true });
          if (editor.selection) insertFragment(fragment, { ...options, at: editor.selection });
        }),
      { isolate: true }
    );
  };
  return editor;
}
