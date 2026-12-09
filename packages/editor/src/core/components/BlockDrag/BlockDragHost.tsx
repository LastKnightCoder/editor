import { useContext, type ReactNode } from "react";
import type { Element } from "slate";
import { useSlateStatic, useReadOnly } from "slate-react";
import { cn } from "@tau/ui";

import { useInheritedKit } from "../../kit/context";
import type { ExtensionAssembly } from "../../kit/ExtensionAssembly";
import useDragAndDrop from "../../hooks/useDragAndDrop";
import { useDragHandlerMenu } from "../../hooks/useDragHandlerMenu";
import { useTouchInteraction } from "../../services/interaction";
import EditorContextMenu from "../EditorContextMenu";
import type { BlockSideDropHandler, ElementDragSpec } from "../../api/drag";
import {
  BLOCK_DRAG_GROUP,
  DragHandle,
  DropIndicator,
  SideDropIndicator,
  dimWhileDragging,
} from ".";
import { ShowDragHandleContext } from "./context";

/**
 * 拖拽 chrome 的唯一渲染点（01 §5.4 拖拽声明化）：手柄、插入线、悬停标记（ed-block）、
 * 源块退隐与手柄菜单都由这里渲染，块组件只渲染内容。元素类型没有 drag 声明时原样透传，
 * 不添加任何 DOM——未声明拖拽的类型（行内元素、列表项等）与迁移前一样没有 chrome。
 */

function BlockDragHostInner({
  element,
  dragSpec,
  dragSpecs,
  assembly,
  sideDropHandlers,
  children,
}: {
  element: Element;
  dragSpec: ElementDragSpec;
  dragSpecs: ReadonlyMap<string, ElementDragSpec>;
  assembly?: ExtensionAssembly;
  sideDropHandlers?: readonly BlockSideDropHandler[];
  children: ReactNode;
}) {
  const editor = useSlateStatic();
  const readOnly = useReadOnly();
  const showDragHandle = useContext(ShowDragHandleContext);

  const {
    drag,
    drop,
    isDragging,
    isBefore,
    dropSide,
    isNoOpDrop,
    isOverCurrent,
    canDrop,
    canDrag,
  } = useDragAndDrop({
    element,
    dragSpec,
    dragSpecs,
    assembly,
    sideDropHandlers,
  });
  const { menuProps, dragHandlerProps } = useDragHandlerMenu({ element, editor });

  const dropActive = isOverCurrent && canDrop && (dropSide !== null || !isNoOpDrop);

  return (
    <div
      ref={drop}
      data-dragging-source={isDragging || undefined}
      className={cn("relative", BLOCK_DRAG_GROUP, dimWhileDragging(isDragging))}
    >
      <DropIndicator active={dropActive && dropSide === null} before={isBefore} />
      <SideDropIndicator active={dropActive && dropSide !== null} side={dropSide ?? "left"} />
      {children}
      {canDrag && showDragHandle && (
        <>
          <DragHandle
            dragRef={drag}
            canDrag
            onClick={dragHandlerProps.onClick}
            className={
              typeof dragSpec.handleClassName === "function"
                ? dragSpec.handleClassName(element)
                : dragSpec.handleClassName
            }
          />
          <EditorContextMenu {...menuProps} readonly={readOnly} />
        </>
      )}
    </div>
  );
}

export function BlockDragHost({ element, children }: { element: Element; children: ReactNode }) {
  const kit = useInheritedKit();
  const touch = useTouchInteraction();
  const dragSpecs = kit?.assembly.dragSpecs;
  const dragSpec = dragSpecs?.get(element.type);
  if (touch || !dragSpec || !dragSpecs) return <>{children}</>;
  return (
    <BlockDragHostInner
      element={element}
      dragSpec={dragSpec}
      dragSpecs={dragSpecs}
      assembly={kit?.assembly}
      sideDropHandlers={kit?.assembly.sideDropHandlers}
    >
      {children}
    </BlockDragHostInner>
  );
}
