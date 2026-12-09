import { withNewUndoStep } from "../utils/undoStep";
import { editorT, type EditorMessageKey } from "../../i18n-runtime";
import { useState, useCallback, useEffect, useRef, type RefCallback } from "react";
import { Editor, Element, Node, Path, Transforms } from "slate";
import { useDrag, useDrop } from "react-dnd";
import { getEmptyImage } from "react-dnd-html5-backend";
import { ReactEditor, useSlateStatic, useReadOnly } from "slate-react";
import type { DropTargetMonitor, XYCoord } from "react-dnd";
import { findPathSafely, getNodeAtPathSafely } from "../utils/path";
import type {
  BlockDropSide,
  BlockSideDropContext,
  BlockSideDropHandler,
  ElementDragSpec,
} from "../api/drag";
import type { ExtensionAssembly } from "../kit/ExtensionAssembly";
import {
  EDITOR_DRAG_TYPE,
  clearActiveSideDrop,
  setActiveSideDrop,
  type BlockDragItem,
} from "../components/BlockDrag/dragSession";
import { resolveDragPreview } from "../components/BlockDrag/resolvePreview";
import { contentFragmentTransferOf } from "../api/clipboardFragment";
import { captureElementSubmission } from "../api/submission";
import { notifierOf } from "../services/editorNotifier";
import { getCommandElementPath } from "../utils/commandTarget";
import { submissionScopeSignal } from "../kit/submissionScope";

/**
 * 块级拖拽的内核实现（01 §5.4 拖拽声明化）：只给 BlockDragHost 用，
 * 可拖性由元素类型上的 drag 声明决定——self 沿祖先链查 children，放置沿祖先链查 accepts。
 */

interface IUseDragAndDropParams {
  element: Element;
  /** 本块的拖拽声明（装配聚合）；无声明就没有 chrome，不会进到这里 */
  dragSpec: ElementDragSpec;
  /** 全量声明表（查祖先链） */
  dragSpecs: ReadonlyMap<string, ElementDragSpec>;
  /** 扩展装配（预览兜底查询块面板名称） */
  assembly?: ExtensionAssembly;
  /** 扩展声明的左右边缘放置处理器 */
  sideDropHandlers?: readonly BlockSideDropHandler[];
}

type IDragItem = BlockDragItem;

const pendingMoves = new WeakSet<Element>();

class BlockMoveError extends Error {
  constructor(
    readonly messageKey: EditorMessageKey,
    diagnostic: string
  ) {
    super(diagnostic);
  }
}

async function moveBetweenEditors(
  item: IDragItem,
  editor: Editor,
  targetElement: Element,
  targetPath: Path,
  before: boolean
): Promise<void> {
  const { sourceEditor, dragPath, dragElementSnapshot } = item;
  if (pendingMoves.has(dragElementSnapshot)) return;
  const from = contentFragmentTransferOf(sourceEditor);
  const to = contentFragmentTransferOf(editor);
  if (from && !to) return;
  const sourcePath = getCommandElementPath(sourceEditor, {
    element: dragElementSnapshot,
    path: dragPath,
  });
  if (!sourcePath) return;
  const sourceRef = Editor.pathRef(sourceEditor, sourcePath);
  let blockPath: Path | null;
  try {
    from?.flushInputs();
  } catch (error) {
    notifierOf(editor).error(
      error instanceof Error ? error.message : editorT(editor, "core.move.unsaved")
    );
    return;
  } finally {
    blockPath = sourceRef.unref();
  }
  const block = blockPath && getNodeAtPathSafely(sourceEditor, blockPath);
  if (
    !Element.isElement(block) ||
    block.type !== dragElementSnapshot.type ||
    pendingMoves.has(block)
  )
    return;
  const source = captureElementSubmission(sourceEditor, {
    element: block,
    path: blockPath ?? undefined,
  });
  const target = captureElementSubmission(editor, {
    element: targetElement,
    path: targetPath,
    signal: source.signal,
  });
  const targetScope = submissionScopeSignal(editor);
  pendingMoves.add(block);
  let inserted: ReturnType<typeof Editor.pathRef> | undefined;
  try {
    if (source.check() || target.check()) return;
    if (from && to) await from.flushWrites?.();
    if (source.check() || target.check()) return;
    const fragment =
      from && to
        ? await to.prepare(from.serialize([block]), target.signal)
        : [structuredClone(block)];
    if (fragment?.length !== 1 || source.check()) return;
    const result = target.commit(({ path }) => {
      const at = before ? path : Path.next(path);
      const previous = getNodeAtPathSafely(editor, at);
      Editor.withoutNormalizing(editor, () => {
        Transforms.insertNodes(editor, fragment, { at });
        const node = getNodeAtPathSafely(editor, at);
        if (Element.isElement(node) && node !== previous && node.type === fragment[0].type)
          inserted = Editor.pathRef(editor, at);
      });
      return undefined;
    });
    if (result.status === "discarded") return;
    if (!inserted?.current)
      throw new BlockMoveError("core.move.notInserted", "目标未插入该块，源块已保留");
    const confirmation = to?.flushWrites?.();
    if (confirmation) await confirmation;
    if (!inserted.current || targetScope?.aborted)
      throw new BlockMoveError("core.move.targetGone", "目标块已失效，源块已保留");
    const removed = source.commit(({ path }) => {
      Transforms.removeNodes(sourceEditor, { at: path });
      return undefined;
    });
    if (removed.status === "discarded")
      notifierOf(editor).warning(editorT(editor, "core.move.copied"));
  } catch (error) {
    notifierOf(editor).error(
      error instanceof BlockMoveError
        ? editorT(editor, error.messageKey)
        : error instanceof Error
          ? error.message
          : editorT(editor, "core.move.failed")
    );
  } finally {
    inserted?.unref();
    source.dispose();
    target.dispose();
    pendingMoves.delete(block);
  }
}

const moveNode = (editor: Editor, dragPath: Path, dropPath: Path, isBefore: boolean) => {
  // 如果 dropPath 是 dragPath 的子节点，不允许移动
  if (Path.isAncestor(dragPath, dropPath)) {
    return;
  }
  const dragParentPath = Path.parent(dragPath);
  const dropParentPath = Path.parent(dropPath);
  if (Path.equals(dragParentPath, dropParentPath)) {
    // dragPath 在 dropPath 前面
    if (Path.isBefore(dragPath, dropPath)) {
      Transforms.moveNodes(editor, {
        at: dragPath,
        to: isBefore ? Path.previous(dropPath) : dropPath,
        voids: true,
      });
    } else {
      Transforms.moveNodes(editor, {
        at: dragPath,
        to: isBefore ? dropPath : Path.next(dropPath),
        voids: true,
      });
    }
  } else {
    // 不在同一级别
    const isDragBeforeDrop = Path.isBefore(dragPath, dropPath);
    if (isDragBeforeDrop) {
      if (Path.common(dragPath, dropPath) !== dragParentPath) {
        // drag 嵌套，移动 drag 不会改变 drop 的 path
        Transforms.moveNodes(editor, {
          at: dragPath,
          to: isBefore ? dropPath : Path.next(dropPath),
          voids: true,
        });
      } else {
        // drop 在 common 那一层要前移
        const toDropPath = isBefore ? dropPath : Path.next(dropPath);
        toDropPath[dragParentPath.length] += 1;
        Transforms.moveNodes(editor, {
          at: dragPath,
          to: toDropPath,
        });
      }
    } else {
      // drag 在 drop 后面，不论怎么样， drop 的 path 都不会改变
      Transforms.moveNodes(editor, {
        at: dragPath,
        to: isBefore ? dropPath : Path.next(dropPath),
      });
    }
  }
};

const SIDE_DROP_EDGE_RATIO = 0.16;

/** 同父级下落在源块紧邻的前块下方或后块上方不会改变顺序，抑制误导性的插入线与空撤销步。 */
const isNoOpVerticalDrop = (
  editor: Editor,
  item: IDragItem,
  dropPath: Path,
  before: boolean
): boolean => {
  if (item.sourceEditor !== editor) return false;
  const dragPath = getCommandElementPath(editor, {
    element: item.dragElementSnapshot,
    path: item.dragPath,
  });
  if (!dragPath) return false;
  if (Path.equals(dragPath, dropPath) || Path.isAncestor(dragPath, dropPath)) return true;
  if (!Path.equals(Path.parent(dragPath), Path.parent(dropPath))) return false;
  if (!before && Path.equals(Path.next(dropPath), dragPath)) return true;
  if (before && Path.equals(Path.next(dragPath), dropPath)) return true;
  return false;
};

const isBeforeBlock = (editor: Editor, element: Element, offset: XYCoord | null) => {
  if (!offset) return undefined;
  try {
    const rect = ReactEditor.toDOMNode(editor, element).getBoundingClientRect();
    return offset.y < rect.top + rect.height / 2;
  } catch {
    return undefined;
  }
};

const resolveSideDrop = (
  editor: Editor,
  element: Element,
  dropPath: Path,
  item: IDragItem,
  offset: XYCoord | null,
  sideDropHandlers: readonly BlockSideDropHandler[] | undefined
): { side: BlockDropSide; handler: BlockSideDropHandler; ctx: BlockSideDropContext } | null => {
  if (!offset || !sideDropHandlers?.length || item.sourceEditor !== editor) return null;
  let rect: DOMRect;
  try {
    rect = ReactEditor.toDOMNode(editor, element).getBoundingClientRect();
  } catch {
    return null;
  }
  if (rect.width <= 0) return null;
  if (
    offset.x < rect.left ||
    offset.x > rect.right ||
    offset.y < rect.top ||
    offset.y > rect.bottom
  )
    return null;
  const relX = (offset.x - rect.left) / rect.width;
  const side: BlockDropSide | null =
    relX < SIDE_DROP_EDGE_RATIO ? "left" : relX > 1 - SIDE_DROP_EDGE_RATIO ? "right" : null;
  if (!side) return null;

  const dragPath = getCommandElementPath(editor, {
    element: item.dragElementSnapshot,
    path: item.dragPath,
  });
  if (!dragPath || Path.equals(dragPath, dropPath) || Path.isAncestor(dragPath, dropPath))
    return null;
  const dragNode = getNodeAtPathSafely(editor, dragPath);
  if (!Element.isElement(dragNode)) return null;

  const ctx: BlockSideDropContext = {
    editor,
    dragElement: dragNode,
    dragPath,
    dropElement: element,
    dropPath,
    side,
  };
  for (const handler of sideDropHandlers) {
    try {
      if (handler.canDrop(ctx)) return { side, handler, ctx };
    } catch (error) {
      console.error("[editor] sideDrop canDrop 出错:", error);
    }
  }
  return null;
};

/** 祖先声明 children: false 时，子块不作为拖拽源或放置目标。 */
const ancestorsAllowChildren = (
  editor: Editor,
  dragSpecs: ReadonlyMap<string, ElementDragSpec>,
  path: Path
): boolean => {
  for (let current = Path.parent(path); current.length > 0; current = Path.parent(current)) {
    try {
      const ancestor = Node.get(editor, current) as Element;
      const spec = dragSpecs.get(ancestor.type);
      if (spec && !spec.children) return false;
    } catch {
      return false;
    }
  }
  return true;
};

/**
 * 沿祖先链查 accepts：drop 目标自己与所有声明了 accepts 的祖先都要接受拖动元素。
 * 「拖到容器内部的子块前后」意味着进入容器，所以祖先的 accepts 也作数（容器不必认识子块类型）。
 */
const ancestorsAccept = (
  editor: Editor,
  dragSpecs: ReadonlyMap<string, ElementDragSpec>,
  dropPath: Path,
  dragElement: Element
): boolean => {
  for (let current = dropPath; current.length > 0; current = Path.parent(current)) {
    try {
      const node = Node.get(editor, current) as Element;
      const spec = dragSpecs.get(node.type);
      if (spec?.accepts && !spec.accepts(dragElement)) return false;
    } catch {
      return false;
    }
  }
  return true;
};

const useDragAndDrop = (params: IUseDragAndDropParams) => {
  const editor = useSlateStatic();
  const readOnly = useReadOnly();
  const { element, dragSpec, dragSpecs, assembly, sideDropHandlers } = params;

  const [isBefore, setIsBefore] = useState(false);
  const [dropSide, setDropSide] = useState<BlockDropSide | null>(null);
  const [isNoOpDrop, setIsNoOpDrop] = useState(false);
  const sideDropSourceRef = useRef<Editor | null>(null);

  const getCurrentElementPath = useCallback(() => {
    return findPathSafely(editor, element);
  }, [editor, element]);

  // 使用 useCallback 优化 canDrag 函数
  const canDragFn = useCallback(() => {
    if (!dragSpec.self) return false;
    const path = getCurrentElementPath();
    if (!path) return false;
    return (
      ancestorsAllowChildren(editor, dragSpecs, path) &&
      Editor.isBlock(editor, element) &&
      !readOnly
    );
  }, [dragSpec, dragSpecs, editor, element, getCurrentElementPath, readOnly]);

  // 拖拽相关部分：接入空图禁用浏览器原生截屏，由 BlockDragLayer 统一渲染跟随卡
  const [{ isDragging }, dragConnector, previewConnector] = useDrag(
    {
      type: EDITOR_DRAG_TYPE,
      item: () => {
        const dragPath = getCurrentElementPath();
        if (!dragPath) {
          return null;
        }
        const dragElementSnapshot = Node.get(editor, dragPath) as Element;
        return {
          sourceEditor: editor,
          dragPath,
          dragElementSnapshot,
          preview: resolveDragPreview({
            editor,
            element: dragElementSnapshot,
            dragSpec,
            assembly,
          }),
        };
      },
      end: () => {
        clearActiveSideDrop(editor);
      },
      canDrag: canDragFn,
      collect: monitor => ({
        isDragging: monitor.isDragging(),
      }),
    },
    [readOnly, element, canDragFn, dragSpec, assembly, editor]
  );

  useEffect(() => {
    previewConnector(getEmptyImage(), { captureDraggingState: true });
  }, [previewConnector]);

  // 使用 useCallback 优化 canDrop 函数
  const canDropFn = useCallback(
    (item: IDragItem) => {
      if (readOnly) {
        return false;
      }
      const dropPath = getCurrentElementPath();
      if (!dropPath) {
        return false;
      }
      if (!ancestorsAllowChildren(editor, dragSpecs, dropPath)) return false;
      const dragEditor = item.sourceEditor;
      if (editor !== dragEditor) {
        const from = contentFragmentTransferOf(dragEditor);
        const to = contentFragmentTransferOf(editor);
        if (from && (!to || from.documentKey() === to.documentKey())) return false;
      }

      // 放置谓词沿祖先链求值（如勾选项只接受同类落进来）
      if (!ancestorsAccept(editor, dragSpecs, dropPath, item.dragElementSnapshot)) {
        return false;
      }

      const dragPath = item.dragPath;
      const dragElement = item.dragElementSnapshot;
      if (dragEditor.isBlock(dragElement) && editor.isBlock(element)) {
        return editor !== dragEditor || !Path.equals(dragPath, dropPath);
      }
      return false;
    },
    [editor, element, dragSpecs, getCurrentElementPath, readOnly]
  );

  // 使用 useCallback 优化 hover 函数
  const hoverFn = useCallback(
    (item: IDragItem, monitor: DropTargetMonitor) => {
      if (!monitor.canDrop()) {
        return;
      }
      const offset = monitor.getClientOffset();
      const dropPath = getCurrentElementPath();
      const sideMatch =
        dropPath && resolveSideDrop(editor, element, dropPath, item, offset, sideDropHandlers);
      if (sideMatch) {
        setDropSide(sideMatch.side);
        setIsNoOpDrop(false);
        sideDropSourceRef.current = item.sourceEditor;
        setActiveSideDrop(item.sourceEditor, element, sideMatch.side);
        return;
      }
      setDropSide(null);
      if (sideDropSourceRef.current) {
        clearActiveSideDrop(sideDropSourceRef.current, element);
        sideDropSourceRef.current = null;
      }
      const before = isBeforeBlock(editor, element, offset);
      if (before !== undefined) {
        setIsBefore(before);
        setIsNoOpDrop(dropPath ? isNoOpVerticalDrop(editor, item, dropPath, before) : false);
      }
    },
    [editor, element, getCurrentElementPath, sideDropHandlers]
  );

  // 使用 useCallback 优化 drop 函数
  const dropFn = useCallback(
    (item: IDragItem, monitor: DropTargetMonitor) => {
      const didDrop = monitor.didDrop();
      if (didDrop) {
        return;
      }
      try {
        clearActiveSideDrop(item.sourceEditor);
        sideDropSourceRef.current = null;
        const dropPath = getCurrentElementPath();
        const offset = monitor.getClientOffset();
        if (!dropPath) {
          return;
        }

        const sideMatch = resolveSideDrop(
          editor,
          element,
          dropPath,
          item,
          offset,
          sideDropHandlers
        );
        if (sideMatch) {
          setDropSide(null);
          if (sideMatch.handler.drop(sideMatch.ctx)) {
            return;
          }
        }

        // 松手可能早于插入线的状态更新，直接使用本次落点坐标。
        const before = isBeforeBlock(editor, element, offset);
        if (before === undefined) {
          return;
        }
        if (isNoOpVerticalDrop(editor, item, dropPath, before)) {
          return;
        }

        const dragEditor = item.sourceEditor;
        if (editor !== dragEditor) {
          void moveBetweenEditors(item, editor, element, dropPath, before);
          return;
        }

        const dragPath = getCommandElementPath(dragEditor, {
          element: item.dragElementSnapshot,
          path: item.dragPath,
        });
        if (dragPath)
          withNewUndoStep(editor, () => moveNode(editor, dragPath, dropPath, before), {
            isolate: true,
          });
      } catch (e) {
        console.error(e);
      }
    },
    [editor, element, getCurrentElementPath, sideDropHandlers]
  );

  // 放置相关部分
  const [{ canDrop, isOverCurrent }, dropConnector] = useDrop<
    IDragItem,
    void,
    {
      isOverCurrent: boolean;
      canDrop: boolean;
    }
  >(
    {
      accept: EDITOR_DRAG_TYPE,
      canDrop: canDropFn,
      collect: monitor => {
        return {
          isOverCurrent: monitor.isOver({ shallow: true }),
          canDrop: monitor.canDrop(),
        };
      },
      hover: hoverFn,
      drop: dropFn,
    },
    [canDropFn, hoverFn, dropFn]
  );

  useEffect(() => {
    if (!isOverCurrent && sideDropSourceRef.current) {
      clearActiveSideDrop(sideDropSourceRef.current, element);
      sideDropSourceRef.current = null;
    }
  }, [isOverCurrent, element]);

  useEffect(() => {
    return () => {
      if (sideDropSourceRef.current) {
        clearActiveSideDrop(sideDropSourceRef.current, element);
        sideDropSourceRef.current = null;
      }
    };
  }, [element]);

  const drag = useCallback<RefCallback<HTMLDivElement>>(
    node => {
      dragConnector(node);
    },
    [dragConnector]
  );

  const drop = useCallback<RefCallback<HTMLDivElement>>(
    node => {
      dropConnector(node);
    },
    [dropConnector]
  );
  const path = getCurrentElementPath();

  return {
    drag,
    // 未接入的子块由可接收放置的祖先提供插入线和落点。
    drop: path && ancestorsAllowChildren(editor, dragSpecs, path) ? drop : undefined,
    isDragging,
    isBefore,
    dropSide: isOverCurrent ? dropSide : null,
    isNoOpDrop: isOverCurrent ? isNoOpDrop : false,
    isOverCurrent,
    canDrop,
    // 拖拽期间 monitor.canDrag() 会变为 false，手柄仍需留在 DOM 中。
    canDrag: canDragFn(),
  };
};

export default useDragAndDrop;
