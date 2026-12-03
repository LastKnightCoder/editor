import type { Editor, Element, Path } from "slate";

/**
 * 拖拽声明（01 §5.4）：知识归属容器——块自己声明可拖性与放置谓词，
 * 内核（BlockDragHost）统一渲染手柄 / 插入线 / 悬停标记，块组件只渲染内容。
 */

export type BlockDropSide = "left" | "right";

export interface BlockSideDropContext {
  editor: Editor;
  dragElement: Element;
  dragPath: Path;
  dropElement: Element;
  dropPath: Path;
  side: BlockDropSide;
}

/** 块左右边缘放置处理器：由布局类扩展声明，内核仅负责热区判定与竖向指示线渲染。 */
export interface BlockSideDropHandler {
  canDrop(ctx: BlockSideDropContext): boolean;
  drop(ctx: BlockSideDropContext): boolean;
}

export interface ElementDragSpec {
  /** 自身可拖（显示手柄）；false 时本块仅作为放置目标参与 */
  self: boolean;
  /** 内部子块是否参与块级拖拽；false 时子块没有手柄，也不作为放置目标。 */
  children: boolean;
  /**
   * 放置谓词：拖动元素能否落到本块（含本块内部）。缺省接受任何块。
   * 「拖到本块内部的子块前后」也经过本谓词——容器不必认识子块的类型细节。
   */
  accepts?: (dragElement: Element) => boolean;
  /**
   * 手柄位置微调（经 cn 合并，可覆盖默认 left / top / 尺寸；如标题让出折叠箭头的位置）。
   * 手柄挂在 chrome wrapper 上，em 按 wrapper（正文）字号计算；需随元素属性变化（如标题级别）时传函数。
   */
  handleClassName?: string | ((element: Element) => string | undefined);
}

/** `true` 是 `{ self: true, children: true }` 的简写；未声明的类型没有拖拽 chrome */
export type ElementDrag = boolean | ElementDragSpec;

export const normalizeDragSpec = (drag: ElementDrag | undefined): ElementDragSpec | undefined =>
  drag === undefined
    ? undefined
    : drag === true
      ? { self: true, children: true }
      : drag === false
        ? { self: false, children: false }
        : drag;
