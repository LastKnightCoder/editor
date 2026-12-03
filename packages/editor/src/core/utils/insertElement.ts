import { Editor, Path, Transforms, Element, Node } from "slate";

import { isParagraphAndEmpty, isCollapsed, replaceNode } from "./editor";

import { isParagraphElement } from "../model/paragraph";
import { BlockElement } from "../types";

import { getSelectionSnapshot, isSelectionSnapshotUnchanged } from "./selectionSnapshot";

import { currentElementDefinition, getElementVersionResolver } from "../api/elementVersions";

/** 判断段落所在的结构槽是否允许插入同级块，移动面板也可以查询保存的选区。 */
export function allowsParagraphBlockInsertion(editor: Editor, at = editor.selection): boolean {
  if (!at) return true;
  if (!Node.has(editor, at.focus.path)) return false;
  const entry = Editor.above(editor, {
    at: at.focus,
    match: n => Element.isElement(n) && n.type === "paragraph",
  });
  if (!entry) return true;
  const [parent] = Editor.parent(editor, entry[1]);
  if (!Element.isElement(parent)) return true;
  const definition =
    getElementVersionResolver(editor)?.(parent)?.element ??
    currentElementDefinition(editor, parent.type);
  return !definition?.fixedParagraphBody;
}

interface InsertElementOptions {
  select?: boolean;
  reverse?: boolean;
}

export const focusInsertedPreviewElement = (editor: Editor, path?: Path, retry = 5) => {
  if (!path || retry <= 0 || typeof document === "undefined") {
    return;
  }
  const selectionSnapshot = getSelectionSnapshot(editor.selection);
  if (!selectionSnapshot) {
    return;
  }
  const focusEditor = (leftTryCount: number) => {
    if (leftTryCount <= 0 || !isSelectionSnapshotUnchanged(editor, selectionSnapshot)) {
      return;
    }
    setTimeout(() => {
      if (!isSelectionSnapshotUnchanged(editor, selectionSnapshot)) {
        return;
      }
      let node: Node | undefined;
      try {
        node = Node.get(editor, path);
      } catch {
        node = undefined;
      }
      if (node && Element.isElement(node)) {
        const focusEvent = new CustomEvent("preview-editor-focus", {
          detail: {
            element: node,
            path,
          },
        });
        document.dispatchEvent(focusEvent);
      }
      focusEditor(leftTryCount - 1);
    }, 80);
  };
  focusEditor(retry);
};

const findInsertAnchor = (editor: Editor) => {
  if (!isCollapsed(editor) || !allowsParagraphBlockInsertion(editor)) {
    return;
  }
  const [match] = Editor.nodes(editor, {
    match: n => n.type === "paragraph",
    mode: "lowest",
  });
  return match;
};

export function withParagraphBodyInsertion(editor: Editor): Editor {
  const insert = editor.insertFragment;
  editor.insertFragment = (fragment, options) => {
    const target = options?.at ?? editor.selection;
    if (
      target &&
      fragment.some(
        node => Element.isElement(node) && Editor.isBlock(editor, node) && !isParagraphElement(node)
      ) &&
      !allowsParagraphBlockInsertion(editor, Editor.range(editor, target))
    )
      return;
    insert(fragment, options);
  };
  return editor;
}

/** 弹出输入面板前与最终提交时共用同一插入条件。 */
export const canSetOrInsertNode = (editor: Editor) => !!findInsertAnchor(editor);

export const setOrInsertNode = (
  editor: Editor,
  node: BlockElement,
  options: InsertElementOptions = {}
) => {
  const match = findInsertAnchor(editor);
  if (!match) {
    return;
  }
  if (isParagraphAndEmpty(editor)) {
    return replaceNode(editor, node, n => n.type === "paragraph", options);
  } else {
    Transforms.insertNodes(editor, node, options);
    return Path.next(match[1]);
  }
};
