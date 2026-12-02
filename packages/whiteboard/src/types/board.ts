import React from "react";
import { Selection } from "./selection.ts";
import Board from "../Board.tsx";
import { Point } from "./point.ts";
import { CustomOffset } from "./arrow.ts";
import type { IElementCapabilities } from "./capabilities.ts";
import type { InteractionState } from "../interactions/InteractionState.ts";
import type { BoardElement, ElementBounds, BoardContextMenuPayload } from "./element";
export type { BoardElement, ElementBounds, BoardContextMenuPayload } from "./element";

export { default as Board } from "../Board.tsx";

// 右键菜单上下文（扩展 BoardContextMenuPayload，包含 board 实例）
export interface ContextMenuContext extends BoardContextMenuPayload {
  board: Board;
}

/** 右键菜单分区，按此顺序排列，分区之间画分隔线；未声明的条目归入 element（类型专属） */
export const MENU_SECTIONS = [
  "clipboard",
  "style",
  "arrange",
  "structure",
  "element",
  "output",
] as const;
export type MenuSection = (typeof MENU_SECTIONS)[number];

// 插件返回的右键菜单项
export interface PluginContextMenuItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  /** 不可用的原因，禁用时显示在快捷键位置 */
  disabledReason?: string;
  section?: MenuSection;
  /** 子菜单内的分组：相邻条目分组不同时画分隔线 */
  subgroup?: string;
  priority: number; // 排序优先级，数字越小越靠前
  children?: PluginContextMenuItem[]; // 支持两级嵌套
  onSelect: (context: ContextMenuContext) => void;
}

export type EventHandler = (event: Event & any, board: Board) => void | boolean;
export type Events =
  | "onMouseDown"
  | "onMouseMove"
  | "onMouseUp"
  | "onMouseEnter"
  | "onMouseLeave"
  | "onContextMenu"
  | "onClick"
  | "onDblClick"
  | "onGlobalMouseDown"
  | "onGlobalMouseUp"
  | "onKeyDown"
  | "onKeyUp"
  | "onWheel"
  | "onPointerDown"
  | "onPointerUp"
  | "onPointerMove"
  | "onGlobalPointerDown"
  | "onGlobalPointerUp"
  | "onGlobalPointerMove"
  | "onGlobalPointerCancel"
  | "onPaste"
  | "onCopy"
  | "onCut"
  | "onDrop"
  | "onDragOver"
  | "onDragEnter"
  | "onDragLeave";

export interface IBoardPlugin {
  dispose?(): void;
  name: string;
  /** 限定命中查询的按键；未声明时保留全部按键。 */
  claimPointerButton?: number;
  /**
   * 元素类型自定义指针手势声明：pointerdown 命中该类型元素时由交互内核
   * 在广播前调用，返回手势状态则由内核接管路由（取代通用选择/拖拽并消费
   * 本次 pointerdown）；null 表示不接管。
   */
  claimPointerGesture?(
    board: Board,
    event: PointerEvent,
    hitElement: BoardElement
  ): InteractionState | null;
  onMouseDown?: EventHandler;
  onGlobalMouseDown?: EventHandler;
  onMouseMove?: EventHandler;
  onMouseUp?: EventHandler;
  onGlobalMouseUp?: EventHandler;
  onMouseLeave?: EventHandler;
  onMouseEnter?: EventHandler;
  onClick?: EventHandler;
  onDblClick?: EventHandler;
  onContextMenu?: EventHandler;
  onWheel?: EventHandler;
  onKeyUp?: EventHandler;
  onKeyDown?: EventHandler;
  onPointerDown?: EventHandler;
  onPointerUp?: EventHandler;
  onPointerMove?: EventHandler;
  onGlobalPointerDown?: EventHandler;
  onGlobalPointerUp?: EventHandler;
  onGlobalPointerMove?: EventHandler;
  onGlobalPointerCancel?: EventHandler;
  onPaste?: EventHandler;
  onCopy?: EventHandler;
  onCut?: EventHandler;
  onDrop?: EventHandler;
  onDragOver?: EventHandler;
  onDragEnter?: EventHandler;
  onDragLeave?: EventHandler;
  getArrowBindPoint?(
    board: Board,
    element: BoardElement,
    connectId: string,
    customOffset?: CustomOffset,
    children?: BoardElement[]
  ): Point | null;
  /** 元素当前生效的倾斜角（度，绕中心）；不提供即不倾斜 */
  getRotation?(board: Board, element: BoardElement): number;
  isElementSelected?(
    board: Board,
    element: BoardElement,
    selectArea?: Selection["selectArea"]
  ): boolean;
  moveElement?(
    board: Board,
    element: BoardElement,
    offsetX: number,
    offsetY: number
  ): BoardElement | null;
  isHit?(board: Board, element: BoardElement, x: number, y: number): boolean;
  render?(
    board: Board,
    value: { element: BoardElement; children?: React.ReactNode }
  ): React.ReactElement;
  getBounds?(board: Board, element: BoardElement): ElementBounds | null;
  // 获取右键菜单项
  getContextMenu?: (context: ContextMenuContext) => PluginContextMenuItem[];
  // 声明插件能力
  getCapabilities?: () => IElementCapabilities;
}

// 右键菜单触发弹窗的事件 Payload
export interface ContextMenuModalPayload {
  type: "image" | "video" | "audio" | "webview" | "whiteboard" | "export-image";
  action?: string; // image: local/url/ai; video: local/url/source:<来源 ID>; audio: local/url/tts; whiteboard: create/reference; export-image: board/selection
  selectedElementIds?: string[];
}
