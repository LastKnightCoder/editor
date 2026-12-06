import { menuText } from "../menu-i18n";
import intersect from "path-intersection";
import { ArrowLeftRight, MoveRight, RotateCcw, Tag, Trash2 } from "lucide-react";
import {
  IBoardPlugin,
  ArrowElement,
  Board,
  Point,
  SelectArea,
  ContextMenuContext,
  PluginContextMenuItem,
  EArrowLineType,
  IElementCapabilities,
  SnapBehavior,
  ContainmentBehavior,
  MovementBehavior,
  ChildrenRenderOrder,
} from "../types";
import ArrowElementComponent from "../components/ArrowElementComponent";
import { ARROW_TOOL_ID } from "../constants/tools";
import { ArrowUtil, BoardUtil, CanvasUtil, PointUtil, selectAreaToRect, PathUtil } from "../utils";
import { isMindRelation } from "../utils/mindRelation";
import { sanitizeOrthogonalWaypoints } from "../utils/orthogonalWaypoints";

export class ArrowPlugin implements IBoardPlugin {
  name = "arrow";

  getCapabilities(): IElementCapabilities {
    return {
      snap: {
        behavior: SnapBehavior.None,
      },
      containment: {
        asContainer: ContainmentBehavior.None,
        canBeContained: false,
      },
      movement: {
        behavior: MovementBehavior.FollowBinding,
      },
      render: {
        childrenOrder: ChildrenRenderOrder.Reversed,
        getColorTheme: () => "indigo",
      },
      refLine: {
        participatesInRefLines: false,
      },
      connectable: {
        // 箭头本身不能被其他箭头连接
        connectable: false,
      },
      search: {
        getSearchText: (element, ctx) => ctx.extractRichText((element as ArrowElement).description),
      },
    };
  }

  getContextMenu(context: ContextMenuContext): PluginContextMenuItem[] {
    const { targetElements } = context;
    const items: PluginContextMenuItem[] = [];

    // 右键空白区域 → 添加「创建箭头」菜单
    if (targetElements.length === 0) {
      items.push({
        key: "create-arrow",
        ...menuText(context.board, "menus.arrow"),
        icon: <MoveRight size={14} />,
        priority: 110,
        onSelect: (ctx: ContextMenuContext) => {
          ctx.board.setActiveTool(ARROW_TOOL_ID);
        },
      });
    }

    // 思维导图联系线：编辑标签、反转方向、删除
    if (
      targetElements.length === 1 &&
      targetElements[0].type === "arrow" &&
      !context.board.readonly &&
      isMindRelation(context.board, targetElements[0] as ArrowElement)
    ) {
      const arrow = targetElements[0] as ArrowElement;
      items.push(
        {
          key: "mind-relation-label",
          ...menuText(context.board, "menus.arrow.label"),
          icon: <Tag size={14} />,
          priority: 100,
          onSelect: ctx => ctx.board.emit("tau.arrow.description-edit", { id: arrow.id }),
        },
        {
          key: "mind-relation-reverse",
          ...menuText(context.board, "menus.arrow.reverse"),
          icon: <ArrowLeftRight size={14} />,
          priority: 101,
          onSelect: ctx => {
            const path = PathUtil.getPathByElement(ctx.board, arrow);
            if (!path) return;
            const swap = (from: ArrowElement["source"], to: ArrowElement["target"]) => ({
              ...from,
              marker: to.marker,
            });
            ctx.board.apply({
              type: "set_node",
              path,
              properties: {
                source: arrow.source,
                target: arrow.target,
                points: arrow.points,
                ...(arrow.waypoints ? { waypoints: arrow.waypoints } : {}),
              },
              newProperties: {
                source: swap(arrow.target, arrow.source),
                target: swap(arrow.source, arrow.target),
                points: [...arrow.points].reverse(),
                ...(arrow.waypoints ? { waypoints: [...arrow.waypoints].reverse() } : {}),
              },
            });
          },
        },
        {
          key: "mind-relation-remove",
          ...menuText(context.board, "menus.arrow.removeRelation"),
          icon: <Trash2 size={14} />,
          danger: true,
          priority: 102,
          onSelect: ctx => {
            const path = PathUtil.getPathByElement(ctx.board, arrow);
            if (path) ctx.board.apply({ type: "remove_node", path, node: arrow });
          },
        }
      );
    }

    // 右键选中单个直线箭头 → 添加「恢复直线」菜单
    if (targetElements.length === 1) {
      const element = targetElements[0] as ArrowElement;
      if (
        element.type === "arrow" &&
        element.lineType === "straight" &&
        element.midPoint &&
        element.points.length === 2
      ) {
        // 检查 midPoint 是否在起点和终点的直线上
        const [start, end] = element.points;
        const isOnLine = ArrowUtil.isPointOnLine(start, end, element.midPoint, 1);

        // 只有当 midPoint 不在直线上时才显示"恢复直线"选项
        if (!isOnLine) {
          items.push({
            key: "reset-straight-line",
            ...menuText(context.board, "menus.arrow.straight"),
            icon: <RotateCcw size={14} />,
            priority: 100,
            onSelect: (ctx: ContextMenuContext) => {
              const arrow = ctx.targetElements.find(el => el.type === "arrow") as ArrowElement;
              if (!arrow) return;

              const arrowPath = PathUtil.getPathByElement(ctx.board, arrow);
              if (!arrowPath) return;

              ctx.board.apply([
                {
                  type: "set_node",
                  path: arrowPath,
                  properties: { midPoint: arrow.midPoint },
                  newProperties: { midPoint: undefined },
                },
              ]);
            },
          });
        }
      }

      if (
        element.type === "arrow" &&
        element.lineType === EArrowLineType.ORTHOGONAL &&
        element.points.length === 2 &&
        !context.board.readonly &&
        !element.locked &&
        Array.isArray(element.waypoints) &&
        element.waypoints.length > 0
      ) {
        items.push({
          key: "reset-orthogonal-route",
          ...menuText(context.board, "menus.arrow.resetRoute"),
          icon: <RotateCcw size={14} />,
          priority: 100,
          onSelect: (ctx: ContextMenuContext) => {
            const target = ctx.targetElements.find(el => el.type === "arrow");
            const arrow =
              target && (BoardUtil.getElementById(ctx.board, target.id) as ArrowElement | null);
            if (
              !arrow ||
              arrow.locked ||
              !ctx.board.captureSubmission(arrow)() ||
              arrow.lineType !== EArrowLineType.ORTHOGONAL ||
              !arrow.waypoints?.length
            )
              return;

            const arrowPath = PathUtil.getPathByElement(ctx.board, arrow);
            if (!arrowPath) return;

            ctx.board.apply([
              {
                type: "set_node",
                path: arrowPath,
                properties: { waypoints: arrow.waypoints },
                newProperties: { waypoints: undefined },
              },
            ]);
          },
        });
      }
    }

    return items;
  }

  private getArrowPaddingPath(points: Point[], padding: number) {
    const upperPoints = points.map(point => ({
      x: point.x,
      y: point.y - padding,
    }));
    const lowerPoints = points
      .map(point => ({
        x: point.x,
        y: point.y + padding,
      }))
      .reverse();

    const leftPoints = points.map(point => ({
      x: point.x - padding,
      y: point.y,
    }));
    const rightPoints = points
      .map(point => ({
        x: point.x + padding,
        y: point.y,
      }))
      .reverse();

    return {
      upperPoints,
      lowerPoints,
      leftPoints,
      rightPoints,
    };
  }

  private generateSvgPathFromPoints(points: Point[], isClose = false) {
    if (points.length === 0) return "";
    let path = "";
    const start = points[0];
    path += `M${start.x},${start.y}`;

    for (let i = 1; i < points.length; i++) {
      const point = points[i];
      path += ` L${point.x},${point.y}`;
    }
    if (isClose) {
      path += " Z";
    }
    return path;
  }

  isHit(board: Board, element: ArrowElement, x: number, y: number) {
    const {
      points,
      lineType,
      lineWidth,
      source: { marker: sourceMarker },
      target: { marker: targetMarker },
      midPoint,
    } = element;

    const path =
      lineType === EArrowLineType.ORTHOGONAL && points.length === 2
        ? ArrowUtil.pointsToPolylinePath(this.getPathPoints(board, element))
        : ArrowUtil.getArrowPath({
            points,
            lineType,
            sourceMarker,
            targetMarker,
            sourceConnectId: element.source.connectId,
            targetConnectId: element.target.connectId,
            sourceCustomOffset: element.source.customOffset,
            targetCustomOffset: element.target.customOffset,
            midPoint,
          });

    if (path) {
      // 创建路径，判断 isPointInStroke
      return CanvasUtil.isPointInStroke(new Path2D(path), Math.max(lineWidth, 10), x, y);
    }

    return false;
  }

  onDblClick(event: MouseEvent, board: Board) {
    const point = PointUtil.screenToViewPort(board, event.clientX, event.clientY);
    if (!point) return;

    const hitElements = BoardUtil.getHitElements(board, point.x, point.y);
    const topElement = hitElements[hitElements.length - 1];
    if (!topElement || topElement.type !== "arrow") return;

    board.emit("tau.arrow.description-edit", { id: topElement.id });
    return false;
  }

  moveElement(_board: Board, element: ArrowElement, dx: number, dy: number) {
    const { source, target, midPoint, waypoints } = element;
    if (source.bindId || target.bindId) return null;

    return {
      ...element,
      points: element.points.map(point => ({
        x: point.x + dx,
        y: point.y + dy,
      })),
      ...(midPoint && {
        midPoint: {
          x: midPoint.x + dx,
          y: midPoint.y + dy,
        },
      }),
      ...(Array.isArray(waypoints) &&
        waypoints.length > 0 && {
          waypoints: sanitizeOrthogonalWaypoints(waypoints).map(point => ({
            x: point.x + dx,
            y: point.y + dy,
          })),
        }),
    };
  }

  private getPathPoints(board: Board, element: ArrowElement): Point[] {
    const { points } = element;
    if (element.lineType !== EArrowLineType.ORTHOGONAL || points.length !== 2) return points;
    return ArrowUtil.getCachedOrthogonalPoints(
      board,
      id => BoardUtil.getElementById(board, id),
      element
    );
  }

  getBounds(board: Board, element: ArrowElement) {
    const { points, midPoint } = element;
    if (!points || points.length === 0) {
      return {
        minX: 0,
        minY: 0,
        maxX: 0,
        maxY: 0,
      };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const considerPoints = [...this.getPathPoints(board, element)];

    // 二次贝塞尔曲线的弓背会偏离两端点连线，包围盒必须包含贝塞尔控制点
    // （曲线必落在 start、controlPoint、end 三点构成的凸包内），否则弯曲后弓背
    // 区域会被空间索引预筛选过滤，导致点击曲线无法选中
    if (element.lineType === EArrowLineType.STRAIGHT && points.length === 2 && midPoint) {
      const [start, end] = points;
      if (!ArrowUtil.isPointOnLine(start, end, midPoint, 1)) {
        considerPoints.push(ArrowUtil.getQuadraticControlPoint(start, end, midPoint));
      }
    }

    considerPoints.forEach(point => {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    });

    return { minX, minY, maxX, maxY };
  }

  isElementSelected(
    board: Board,
    element: ArrowElement,
    selectArea: SelectArea | null = board.selection.selectArea
  ) {
    if (!selectArea) return false;
    const { points, midPoint } = element;
    const { x, y, width, height } = selectAreaToRect(selectArea);

    const considerPoints = [...this.getPathPoints(board, element)];

    // 弯曲曲线需把 midPoint 纳入，否则框选罩住弓背但未罩住端点时会漏选
    if (
      element.lineType === EArrowLineType.STRAIGHT &&
      points.length === 2 &&
      midPoint &&
      !ArrowUtil.isPointOnLine(points[0], points[1], midPoint, 1)
    ) {
      // midPoint 是曲线在 t=0.5 处经过的点，恰好位于弓背最远处，插在两端点之间
      considerPoints.splice(1, 0, midPoint);
    }

    const { upperPoints, lowerPoints, leftPoints, rightPoints } = this.getArrowPaddingPath(
      considerPoints,
      10
    );

    const yPath = this.generateSvgPathFromPoints(upperPoints.concat(lowerPoints), true);
    const xPath = this.generateSvgPathFromPoints(leftPoints.concat(rightPoints), true);
    const selectPath = this.generateSvgPathFromPoints(
      [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ],
      true
    );

    return (
      intersect(xPath, selectPath).length > 0 ||
      intersect(yPath, selectPath).length > 0 ||
      considerPoints.some(point =>
        CanvasUtil.isPointInPath(new Path2D(selectPath), point.x, point.y)
      )
    );
  }

  render(_board: Board, { element }: { element: ArrowElement }) {
    return <ArrowElementComponent key={element.id} element={element} />;
  }
}
