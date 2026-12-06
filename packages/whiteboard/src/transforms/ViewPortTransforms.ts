import { ViewPort, Board, BoardElement } from "../types";
import { BOARD_TO_CONTAINER } from "../constants/map.ts";

export class ViewPortTransforms {
  private static readonly animations = new WeakMap<Board, object>();
  static updateZoom(board: Board, newZoom: number, point?: [number, number]) {
    const originViewPort = board.viewPort;
    const container = BOARD_TO_CONTAINER.get(board);
    if (!container) return;
    const newViewport = this.getNewViewport(originViewPort, container, newZoom, point);
    board.apply(
      {
        type: "set_viewport",
        properties: originViewPort,
        newProperties: newViewport,
      },
      false
    );
  }

  static onContainerResize(board: Board) {
    const container = BOARD_TO_CONTAINER.get(board);
    if (!container) return;
    const newViewport = this.getNewViewport(board.viewPort, container, board.viewPort.zoom);
    board.apply(
      {
        type: "set_viewport",
        properties: board.viewPort,
        newProperties: newViewport,
      },
      false
    );
  }

  static moveViewPort(board: Board, minX: number, minY: number) {
    board.apply(
      {
        type: "set_viewport",
        properties: board.viewPort,
        newProperties: {
          minX,
          minY,
        },
      },
      false
    );
  }

  static fitAllElements(board: Board, padding = 50, animate = true, elements?: BoardElement[]) {
    const newViewport = this.getFitViewport(board, padding, elements);
    if (!newViewport) return;

    if (animate) {
      // 使用动画效果
      this.animateToViewport(board, board.viewPort, newViewport, 300);
    } else {
      // 直接应用新视图，无动画
      board.apply(
        {
          type: "set_viewport",
          properties: board.viewPort,
          newProperties: newViewport,
        },
        false
      );
    }
  }

  private static getElementsBounds(board: Board, elements: BoardElement[]) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    elements.forEach(element => {
      const bounds = board.getBounds(element);
      if (!bounds) return;
      minX = Math.min(minX, bounds.minX);
      minY = Math.min(minY, bounds.minY);
      maxX = Math.max(maxX, bounds.maxX);
      maxY = Math.max(maxY, bounds.maxY);
    });

    if (minX === Infinity || minY === Infinity || maxX === -Infinity || maxY === -Infinity) {
      return null;
    }

    return { minX, minY, maxX, maxY };
  }

  /** 容纳指定元素（默认全部）所需的视口；无容器或无有效边界时返回 null */
  static getFitViewport(board: Board, padding = 50, elements?: BoardElement[]): ViewPort | null {
    const container = BOARD_TO_CONTAINER.get(board);
    if (!container) return null;

    // 使用指定的元素或所有元素
    const targetElements = elements || board.children;

    if (targetElements.length === 0) return null;

    const bounds = this.getElementsBounds(board, targetElements);
    if (!bounds) {
      console.warn("未找到有效边界，退出全览");
      return null;
    }

    const minX = bounds.minX - padding;
    const minY = bounds.minY - padding;
    const maxX = bounds.maxX + padding;
    const maxY = bounds.maxY + padding;

    const elementsWidth = maxX - minX;
    const elementsHeight = maxY - minY;

    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;

    const scaleX = containerWidth / elementsWidth;
    const scaleY = containerHeight / elementsHeight;
    const zoom = Math.min(scaleX, scaleY);

    return {
      zoom,
      width: containerWidth / zoom,
      height: containerHeight / zoom,
      minX: minX - (containerWidth / zoom - elementsWidth) / 2,
      minY: minY - (containerHeight / zoom - elementsHeight) / 2,
    };
  }

  /**
   * 从一个视图平滑过渡到另一个视图
   * @param board 白板实例
   * @param startViewport 起始视图
   * @param endViewport 目标视图
   * @param duration 动画持续时间（毫秒）
   * @param easeFunction 缓动函数，默认为缓出效果
   * @returns Promise，动画完成时解析
   */
  static animateToViewport(
    board: Board,
    startViewport: ViewPort,
    endViewport: ViewPort,
    duration = 500,
    easeFunction: (t: number) => number = t => 1 - Math.pow(1 - t, 3)
  ): Promise<void> {
    const animation = {};
    this.animations.set(board, animation);
    let lastViewport = board.viewPort;
    return new Promise(resolve => {
      const startTime = Date.now();
      const finish = () => {
        if (this.animations.get(board) === animation) this.animations.delete(board);
        resolve();
      };

      const animateViewport = () => {
        // 新动画或用户视口操作接管后，旧帧不得写回此前的视角。
        if (
          board.isDestroyed ||
          this.animations.get(board) !== animation ||
          board.viewPort !== lastViewport
        ) {
          finish();
          return;
        }
        const elapsed = Date.now() - startTime;
        const progress = Math.min(elapsed / duration, 1);
        // 使用缓动函数使动画更自然
        const easeProgress = easeFunction(progress);

        const currentViewport = {
          zoom: startViewport.zoom + (endViewport.zoom - startViewport.zoom) * easeProgress,
          width: startViewport.width + (endViewport.width - startViewport.width) * easeProgress,
          height: startViewport.height + (endViewport.height - startViewport.height) * easeProgress,
          minX: startViewport.minX + (endViewport.minX - startViewport.minX) * easeProgress,
          minY: startViewport.minY + (endViewport.minY - startViewport.minY) * easeProgress,
        };

        board.apply(
          {
            type: "set_viewport",
            properties: board.viewPort,
            newProperties: currentViewport,
          },
          false
        );
        lastViewport = board.viewPort;

        if (progress < 1) {
          requestAnimationFrame(animateViewport);
        } else {
          finish();
        }
      };

      animateViewport();
    });
  }

  private static getNewViewport(
    originViewPort: ViewPort,
    container: HTMLDivElement,
    newZoom: number,
    point?: [number, number]
  ): ViewPort {
    const width = container.clientWidth;
    const height = container.clientHeight;

    point = point || [width / 2, height / 2];

    const { zoom, minX, minY } = originViewPort;

    return {
      zoom: newZoom,
      width: width / newZoom,
      height: height / newZoom,
      minX: point[0] * (1 / zoom - 1 / newZoom) + minX,
      minY: point[1] * (1 / zoom - 1 / newZoom) + minY,
    };
  }

  static centerElements(
    board: Board,
    elements: BoardElement[],
    options: { animate: boolean; duration: number; padding: number } = {
      animate: true,
      duration: 300,
      padding: 50,
    }
  ) {
    const container = BOARD_TO_CONTAINER.get(board);
    if (!container) return;

    if (elements.length === 0) return;

    const bounds = this.getElementsBounds(board, elements);
    if (!bounds) return;
    const { minX, minY, maxX, maxY } = bounds;

    const elementsWidth = maxX - minX;
    const elementsHeight = maxY - minY;
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;

    // 当前视口的实际显示尺寸
    const currentViewportWidth = containerWidth / board.viewPort.zoom;
    const currentViewportHeight = containerHeight / board.viewPort.zoom;

    // 判断是否需要缩放
    const needScaling =
      elementsWidth + options.padding * 2 > currentViewportWidth ||
      elementsHeight + options.padding * 2 > currentViewportHeight;

    let newViewport: ViewPort;

    if (needScaling) {
      // 需要缩放：计算合适的缩放比例并居中
      const scaleX = containerWidth / (elementsWidth + options.padding * 2);
      const scaleY = containerHeight / (elementsHeight + options.padding * 2);
      const zoom = Math.min(scaleX, scaleY);

      newViewport = {
        zoom,
        width: containerWidth / zoom,
        height: containerHeight / zoom,
        minX: (minX + maxX) / 2 - containerWidth / zoom / 2,
        minY: (minY + maxY) / 2 - containerHeight / zoom / 2,
      };
    } else {
      // 不需要缩放：保持当前缩放级别，只移动到中心
      const zoom = board.viewPort.zoom;

      newViewport = {
        zoom,
        width: currentViewportWidth,
        height: currentViewportHeight,
        minX: (minX + maxX) / 2 - currentViewportWidth / 2,
        minY: (minY + maxY) / 2 - currentViewportHeight / 2,
      };
    }

    if (options.animate) {
      // 使用动画效果
      this.animateToViewport(board, board.viewPort, newViewport, options.duration);
    } else {
      // 直接应用新视图，无动画
      board.apply(
        {
          type: "set_viewport",
          properties: board.viewPort,
          newProperties: newViewport,
        },
        false
      );
    }
  }

  static centerElementsIfNotInViewPort(board: Board, elements: BoardElement[]) {
    if (elements.length === 0) return;

    const bounds = this.getElementsBounds(board, elements);
    if (!bounds) return;
    const { minX, minY, maxX, maxY } = bounds;

    // 获取当前视口边界
    const viewPort = board.viewPort;
    const viewPortMinX = viewPort.minX;
    const viewPortMinY = viewPort.minY;
    const viewPortMaxX = viewPort.minX + viewPort.width;
    const viewPortMaxY = viewPort.minY + viewPort.height;

    // 判断元素是否完全在视口中
    const isFullyInViewPort =
      minX >= viewPortMinX && minY >= viewPortMinY && maxX <= viewPortMaxX && maxY <= viewPortMaxY;

    // 如果不是完全在视口中，则调用 centerElements 居中元素
    if (!isFullyInViewPort) {
      this.centerElements(board, elements);
    }
  }
}
