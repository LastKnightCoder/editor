import { Board, BoardElement, MindNodeElement, Operation } from "../types";
import { MindUtil } from "./MindUtil";
import { PathUtil } from "./PathUtil";
import { BoardUtil } from "./BoardUtil";
import { isValid } from "./common";
import { relationRemovals, removedNodeIds } from "./mindRelation";
import { ColumnUtil } from "./ColumnUtil";
import { isRichTextContentEmpty } from "./RichTextContentUtil";
import type { ColumnElement } from "../types/column";
import type { RichTextElement } from "../plugins/RichTextPlugin";
import { SelectTransforms } from "../transforms";

export const deleteBoardElements = (board: Board, elements: BoardElement[]): boolean => {
  if (elements.length === 0) return false;
  const valid = elements.map(element => board.captureSubmission(element));
  if (valid.some(check => !check())) return false;
  let deferred = false,
    settled = false;
  const ids = Object.freeze(elements.map(element => element.id));
  board.emit(
    "element:delete-request",
    Object.freeze({
      ids,
      defer: () => {
        deferred = true;
        return {
          cancel: () => {
            settled = true;
          },
          commit: () => {
            if (settled || valid.some(check => !check())) return false;
            settled = true;
            const latest = ids.flatMap(id => {
              const node = BoardUtil.getElementById(board, id);
              return node ? [node] : [];
            });
            const deleted = deleteElements(board, latest);
            if (deleted)
              SelectTransforms.updateSelectArea(board, { selectedElements: [], selectArea: null });
            return deleted;
          },
        };
      },
    })
  );
  if (deferred) return false;
  settled = true;
  return deleteElements(board, elements);
};

const deleteElements = (board: Board, elements: BoardElement[]): boolean => {
  if (!elements.length) return false;

  const selectedIds = new Set(elements.map(element => element.id));

  const mindNodes = elements.filter(element => element.type === "mind-node") as MindNodeElement[];

  const roots = mindNodes
    .map(node => {
      const root = MindUtil.getRoot(board, node);
      if (!root) return null;
      return {
        root,
        node,
      };
    })
    .filter(isValid);

  const rootsMap = new Map<MindNodeElement, MindNodeElement[]>();
  roots.forEach(({ root, node }) => {
    if (!rootsMap.has(root)) {
      rootsMap.set(root, []);
    }
    rootsMap.get(root)?.push(node);
  });

  const mindOps: Operation[] = [];
  const rootsToDelete: MindNodeElement[] = [];
  const removedInTrees = new Set<string>();

  rootsMap.forEach((nodes, root) => {
    const rootPath = PathUtil.getPathByElement(board, root);
    if (!rootPath) return;
    if (selectedIds.has(root.id)) {
      rootsToDelete.push(root);
    } else {
      const newRoot = MindUtil.deleteNodes(root, nodes);
      mindOps.push(...BoardUtil.diffNode(root, newRoot, rootPath));
      removedNodeIds(root, newRoot).forEach(id => removedInTrees.add(id));
    }
  });

  const otherElements = elements.filter(element => element.type !== "mind-node");

  const deleteTargets = [...otherElements, ...rootsToDelete];
  const removedMindIds = new Set(removedInTrees);
  const collectRemoved = (node: BoardElement) => {
    if (node.type === "mind-node") removedMindIds.add(node.id);
    node.children?.forEach(collectRemoved);
  };
  const ops: Operation[] = [];
  for (const element of deleteTargets) {
    const path = PathUtil.getPathByElement(board, element);
    if (!path) continue;
    const current = PathUtil.getElement(board.children, path);
    if (current) collectRemoved(current);
    ops.push({
      type: "remove_node",
      path,
      node: element,
    });
  }

  const relationOps = relationRemovals(board, removedMindIds, selectedIds);

  const finalOps = [...mindOps, ...relationOps, ...ops];
  if (finalOps.length === 0) {
    return false;
  }

  // mindOps 来自 diffNode：需要跳过路径变换并按顺序执行，因此必须标记为 normalized。
  BoardUtil.normalizeOperations(mindOps);
  board.apply(finalOps);
  return true;
};

/**
 * 空白富文本失焦即回收：新建后一个字没打就点走的元素不留在画布上。
 * 仅处理 richtext（card 指向已有卡片），已建过卡片 / 文章的不动；
 * 在列内时先记住父列，删完再按最新状态重排。
 */
export const deleteEmptyRichText = (board: Board, element: BoardElement): boolean => {
  const richText = element as RichTextElement;
  if (richText.type !== "richtext") return false;
  if (richText.entity?.kind === "content") return false;
  if (richText.readonly || richText.linkedCardId || richText.linkedArticleId) return false;
  if (!isRichTextContentEmpty(richText.content)) return false;

  const latest = BoardUtil.getElementById(board, richText.id) as RichTextElement | null;
  if (!latest || latest.entity?.kind === "content" || !isRichTextContentEmpty(latest.content))
    return false;
  const path = PathUtil.getPathByElement(board, latest);
  if (!path) return false;

  const parentColumn = ColumnUtil.findParentColumn(board, latest);
  board.apply({ type: "remove_node", path, node: latest });
  if (parentColumn) {
    const latestColumn = BoardUtil.getElementById(board, parentColumn.id) as ColumnElement | null;
    if (latestColumn) ColumnUtil.relayout(board, latestColumn);
  }
  if (latest.contentId)
    void board.extensions
      ?.execute("tau.richtext.release-content", latest.contentId)
      .catch(error => console.error("释放空白正文失败", error));
  return true;
};

export default deleteBoardElements;
