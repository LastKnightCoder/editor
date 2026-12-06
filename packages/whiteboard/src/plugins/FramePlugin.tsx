import { menuText } from "../menu-i18n";
import { StaticSelectionContext } from "../context";
import { useContext, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useMemoizedFn } from "ahooks";
import { useBoard } from "../hooks/useBoard";
import { Ungroup, Maximize, Frame as FrameIcon } from "lucide-react";
import {
  Board,
  BoardElement,
  EHandlerPosition,
  IBoardPlugin,
  Point,
  FrameElement,
  Operation,
  ContextMenuContext,
  PluginContextMenuItem,
  IElementCapabilities,
} from "../types";
import { FRAME_TOOL_ID } from "../constants/tools";
import {
  SnapBehavior,
  ContainmentBehavior,
  MovementBehavior,
  ChildrenRenderOrder,
} from "../types/capabilities";
import { CommonPlugin } from "./CommonPlugin";
import { FrameUtil, PathUtil, BoardUtil } from "../utils";
import Frame from "../components/Frame";

function FrameRoot({
  element,
  children,
}: {
  element: FrameElement;
  children: (rebasing: boolean) => ReactNode;
}) {
  const board = useBoard(),
    ref = useRef<SVGGElement>(null);
  const isolated = useContext(StaticSelectionContext);
  const rebasePhase = useSyncExternalStore(
    board.framePresentation.subscribe,
    board.framePresentation.rebasePhase
  );
  const register = useMemoizedFn(() =>
    ref.current ? board.framePresentation.register(element, ref.current) : undefined
  );
  useLayoutEffect(
    () => (!isolated ? register() : undefined),
    [board, element.id, isolated, register]
  );
  useLayoutEffect(() => {
    if (!isolated) board.framePresentation.rendered(element);
  }, [board, element, isolated, rebasePhase]);
  return <g ref={ref}>{children(rebasePhase !== 0)}</g>;
}

export class FramePlugin extends CommonPlugin implements IBoardPlugin {
  name = "frame";

  getCapabilities(): IElementCapabilities {
    return {
      snap: {
        behavior: SnapBehavior.Normal,
      },
      containment: {
        asContainer: ContainmentBehavior.Any,
        canBeContained: false,
        layoutChildren: (board, container) =>
          container.autoResize
            ? { ...container, ...FrameUtil.calculateFrameBounds(board, container as FrameElement) }
            : container,
        // 注意：arrow 的排除是多余的,因为 ArrowPlugin 已声明 canBeContained: false
        // 这里只需排除 frame 以防止嵌套
        canContain: (child: BoardElement) => child.type !== "frame",

        buildDragFeedbackOps: (board: Board, container: BoardElement, feedback) => {
          const frame = container as FrameElement;
          const path = PathUtil.getPathByElement(board, frame);
          if (!path) return [];
          const isChildMoveIn = feedback ? feedback.isTarget && !feedback.isCurrent : false;
          if (Boolean(frame.isChildMoveIn) === isChildMoveIn) return [];
          return [
            {
              type: "set_node",
              path,
              properties: { isChildMoveIn: frame.isChildMoveIn },
              newProperties: { isChildMoveIn },
            },
          ];
        },

        isDropFeedbackActive: (container: BoardElement) =>
          (container as FrameElement).isChildMoveIn === true,

        calculateBounds: (board, container) =>
          FrameUtil.calculateFrameBounds(board, container as FrameElement),

        // 容器协议实现
        isElementInContainer: (board: Board, container: BoardElement, element: BoardElement) => {
          const frame = container as FrameElement;
          return FrameUtil.isElementInFrame(
            element,
            frame,
            frame.containmentPolicy,
            board.getBounds(element) ?? undefined
          );
        },

        isChildInContainer: (container: BoardElement, child: BoardElement) => {
          return FrameUtil.isChildInFrame(container as FrameElement, child);
        },

        getDropIndex: (_board: Board, container: BoardElement, _dropY: number) => {
          // Frame 不关心插入顺序，始终添加到末尾
          return (container as FrameElement).children?.length ?? 0;
        },

        prepareElementForInsertion: async (
          _board: Board,
          _container: BoardElement,
          element: BoardElement
        ) => {
          // Frame 不调整元素尺寸，保持原样
          return element;
        },

        onChildInserted: (board: Board, container: BoardElement) => {
          const frame = container as FrameElement;
          if (frame.autoResize) {
            const newBounds = FrameUtil.calculateFrameBounds(board, frame);
            const framePath = PathUtil.getPathByElement(board, frame);
            if (framePath) {
              board.apply(
                {
                  type: "set_node",
                  path: framePath,
                  properties: {
                    x: frame.x,
                    y: frame.y,
                    width: frame.width,
                    height: frame.height,
                  },
                  newProperties: {
                    x: newBounds.x,
                    y: newBounds.y,
                    width: newBounds.width,
                    height: newBounds.height,
                  },
                },
                true
              );
            }
          }
        },

        onChildRemoved: (board: Board, container: BoardElement) => {
          const frame = container as FrameElement;
          if (frame.autoResize) {
            const newBounds = FrameUtil.calculateFrameBounds(board, frame);
            const framePath = PathUtil.getPathByElement(board, frame);
            if (framePath) {
              board.apply(
                {
                  type: "set_node",
                  path: framePath,
                  properties: {
                    x: frame.x,
                    y: frame.y,
                    width: frame.width,
                    height: frame.height,
                  },
                  newProperties: {
                    x: newBounds.x,
                    y: newBounds.y,
                    width: newBounds.width,
                    height: newBounds.height,
                  },
                },
                true
              );
            }
          }
        },
      },
      movement: {
        behavior: MovementBehavior.MoveWithChildren,
        collectMoveSubtree: element => FrameUtil.getAllChildren(element as FrameElement),
      },
      render: {
        childrenOrder: ChildrenRenderOrder.Reversed,
        getColorTheme: () => "purple",
      },
      refLine: {
        participatesInRefLines: true,
      },
      search: {
        getSearchText: element => (element as FrameElement).title,
      },
    };
  }

  getContextMenu(context: ContextMenuContext): PluginContextMenuItem[] {
    const { targetElements } = context;
    const items: PluginContextMenuItem[] = [];

    // 右键空白区域 → 添加「创建 Frame」菜单
    if (targetElements.length === 0) {
      items.push({
        key: "create-frame",
        ...menuText(context.board, "menus.frame"),
        icon: <FrameIcon size={14} />,
        priority: 180,
        onSelect: (ctx: ContextMenuContext) => {
          ctx.board.setActiveTool(FRAME_TOOL_ID);
        },
      });
    }

    // 右键点击 Frame → 添加「解散 Frame」和「自适应内容」菜单
    const frameElement = targetElements.find(el => el.type === "frame") as FrameElement | undefined;
    if (frameElement) {
      items.push({
        key: "dissolve-frame",
        ...menuText(context.board, "menus.frame.dissolve"),
        icon: <Ungroup size={14} />,
        priority: 200,
        onSelect: (ctx: ContextMenuContext) => {
          const frame = ctx.targetElements.find(el => el.type === "frame") as FrameElement;
          if (!frame) return;

          const framePath = PathUtil.getPathByElement(ctx.board, frame);
          if (!framePath) return;

          const ops: Operation[] = [];

          // 将 Frame 内的子元素移动到画板根级别
          frame.children.forEach((_, index) => {
            ops.push({
              type: "move_node",
              path: [...framePath, 0],
              newPath: [ctx.board.children.length + index],
            });
          });

          // 删除 Frame
          ops.push({
            type: "remove_node",
            path: framePath,
            node: frame,
          });

          // 清除选择
          ops.push({
            type: "set_selection",
            properties: ctx.board.selection,
            newProperties: {
              selectedElements: [],
              selectArea: null,
            },
          });

          ctx.board.apply(BoardUtil.normalizeOperations(ops));
        },
      });

      items.push({
        key: "fit-frame-content",
        ...menuText(context.board, "menus.frame.fit"),
        icon: <Maximize size={14} />,
        priority: 201,
        onSelect: (ctx: ContextMenuContext) => {
          const frame = ctx.targetElements.find(el => el.type === "frame") as FrameElement;
          if (!frame) return;

          const newBounds = FrameUtil.calculateFrameFitBounds(ctx.board, frame);
          const framePath = PathUtil.getPathByElement(ctx.board, frame);
          if (!framePath) return;

          ctx.board.apply([
            {
              type: "set_node",
              path: framePath,
              properties: {
                x: frame.x,
                y: frame.y,
                width: frame.width,
                height: frame.height,
              },
              newProperties: {
                x: newBounds.x,
                y: newBounds.y,
                width: newBounds.width,
                height: newBounds.height,
              },
            },
          ]);
        },
      });
    }

    return items;
  }

  moveElement(_board: Board, element: FrameElement, dx: number, dy: number): BoardElement | null {
    return FrameUtil.moveAll(element, dx, dy);
  }

  protected onResize(
    board: Board,
    element: FrameElement,
    position: EHandlerPosition,
    startPoint: Point,
    endPoint: Point,
    isPreserveRatio = false,
    isAdsorb = false
  ) {
    return super.onResize(
      board,
      element,
      position,
      startPoint,
      endPoint,
      isPreserveRatio,
      isAdsorb
    );
  }

  protected onResizeCommit(board: Board, element: FrameElement, historyGroup?: string) {
    const newestFrame = BoardUtil.getElementById(board, element.id) as FrameElement | null;
    if (!newestFrame || newestFrame.type !== "frame") return;

    const framePath = PathUtil.getPathByElement(board, newestFrame);
    if (!framePath) return;

    const ops: Operation[] = [];
    const capService = board.capabilityService;
    const newElementsInArea = board.children.filter((boardElement: BoardElement) => {
      // 创建、拖入和扩大画框使用相同的收纳准入。
      if (!capService.canContain(newestFrame, boardElement)) return false;

      // 跳过已经被其他容器包含的元素
      const parent = BoardUtil.getParent(board, boardElement);
      if (parent && capService.isContainer(parent)) return false;

      return capService.isElementInContainer(newestFrame, boardElement);
    });

    // 处理移出 frame 的元素 - 使用 move_node 从 frame.children 移动到 board.children
    const outChildren = newestFrame.children.filter(child => {
      return !FrameUtil.isElementInFrame(
        child,
        newestFrame,
        "partial",
        board.getBounds(child) ?? undefined
      );
    });

    outChildren.forEach(child => {
      const oldPath = PathUtil.getPathByElement(board, child);
      if (!oldPath) return;

      ops.push({
        type: "move_node",
        path: oldPath,
        newPath: [board.children.length],
      });
    });

    // 处理新进入 frame 的元素 - 使用 move_node 从 board.children 移动到 frame.children
    newElementsInArea.forEach(boardElement => {
      const oldPath = PathUtil.getPathByElement(board, boardElement);
      if (!oldPath) return;

      ops.push({
        type: "move_node",
        path: oldPath,
        newPath: [...framePath, newestFrame.children.length],
      });
    });

    if (ops.length > 0) {
      board.apply(ops, true, historyGroup);
    }
  }

  protected onResizeEnd(board: Board) {
    if (this.originResizeElement && this.originResizeElement.type === "frame") {
      const frame = this.originResizeElement as FrameElement;
      const newestFrame = BoardUtil.getElementById(board, frame.id);

      if (newestFrame && newestFrame.autoResize) {
        const newBounds = FrameUtil.calculateFrameBounds(board, newestFrame as FrameElement);
        const framePath = PathUtil.getPathByElement(board, frame);
        const newFrame = {
          ...newestFrame,
          ...newBounds,
        };

        if (framePath) {
          board.apply([
            {
              type: "set_node",
              path: framePath,
              properties: {
                x: newestFrame.x,
                y: newestFrame.y,
                width: newestFrame.width,
                height: newestFrame.height,
              },
              newProperties: {
                x: newFrame.x,
                y: newFrame.y,
                width: newFrame.width,
                height: newFrame.height,
              },
            },
            {
              type: "set_selection",
              properties: board.selection,
              newProperties: {
                selectedElements: [newFrame],
                selectArea: null,
              },
            },
          ]);
        }
      }
    }

    super.onResizeEnd(board);
  }

  render(
    _board: Board,
    { element, children }: { element: FrameElement; children?: React.ReactNode }
  ) {
    return (
      <FrameRoot key={element.id} element={element}>
        {rebasing => (
          <>
            <Frame
              element={element}
              hideSelection={rebasing}
              onResize={this.onResize.bind(this)}
              onResizeStart={this.onResizeStart.bind(this)}
              onResizeEnd={this.onResizeEnd.bind(this)}
              onResizeCommit={this.onResizeCommit.bind(this)}
            />
            {children}
          </>
        )}
      </FrameRoot>
    );
  }
}
