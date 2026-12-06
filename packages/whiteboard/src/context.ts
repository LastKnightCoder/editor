import { createContext } from "react";
import type { RefObject } from "react";
import { Board, Point, Selection } from "./types";
import { MovingElementsStore } from "./hooks/useElementsMoving";
import type { ConnectPointOwnerStore } from "./utils/ConnectPointOwner";

export interface PointerViewportStore {
  getSnapshot: () => Point | null;
  subscribe: (listener: () => void) => () => void;
  setPoint: (point: Point | null) => void;
}

export const BoardContext = createContext<Board | null>(null);

export class SelectionStore {
  private listeners = new Set<() => void>();
  constructor(private current: Selection | null) {}
  readonly getSnapshot = () => this.current;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  publish(value: Selection | null) {
    if (this.current === value) return;
    this.current = value;
    this.listeners.forEach(listener => listener());
  }
}

export const SelectionContext = createContext<Selection | SelectionStore | null>(null);
/** 静态元素层（选中的箭头/内部连接元素已提升到交互层时）强制无选区；元素级选中订阅据此短路 */
export const StaticSelectionContext = createContext(false);

/** 当前渲染的元素是否锁定：缩放手柄与文字编辑入口据此隐藏；每个元素各自提供，不向子元素继承 */
export const ElementLockedContext = createContext(false);

/** 当前渲染元素的旋转角（度）：缩放手柄据此旋转光标方向；每个元素各自提供 */
export const ElementRotationContext = createContext(0);

/** 导出离屏截图 / 预览等容器内局部覆盖明暗主题；null 表示跟随全局主题 */
export const ThemeOverrideContext = createContext<"light" | "dark" | null>(null);

export const BoardStateContext = createContext<{
  movingStore: MovingElementsStore;
  simplifiedRenderZoomThreshold: number;
  /** 连接点归属仲裁：同一时刻只有一个元素显示悬停连接点 */
  connectPointOwnerStore: ConnectPointOwnerStore | null;
}>({
  movingStore: {
    subscribe: () => () => {},
    getBoardMoving: () => false,
    getElementMoving: () => false,
  },
  simplifiedRenderZoomThreshold: 0.3,
  connectPointOwnerStore: null,
});

export const ArrowConnectPointOverlayContext = createContext<RefObject<SVGGElement | null> | null>(
  null
);

export const PointerViewportStoreContext = createContext<PointerViewportStore | null>(null);
