import type { EntityRef } from "@tau/shared/entity-ref";

/** 元素指向的库内实体：正文实体（EntityRef），或一整份 PDF（文档卡） */
export type BoardEntityRef = EntityRef | { kind: "pdf"; id: number };
import type { ElementSketch } from "./sketch";
import type { Point } from "./point";

/** 白板持久化元素；不依赖 Board 或内部插件实例。 */
export interface BoardElement {
  id: string;
  type: string;
  name?: string;
  groupId?: string;
  /** 锁定：防误操作，不能移动、缩放与删除；受控 API 与 AI 仍可修改 */
  locked?: boolean;
  flipX?: boolean;
  flipY?: boolean;
  children?: BoardElement[];
  resizable?: boolean;
  autoHeight?: boolean;
  entityRef?: BoardEntityRef;
  entity?: import("@tau/db-schema/content-identities").ContentEntityReference;
  sketch?: ElementSketch;
  schemaVersion?: number;
  [key: string]: any;
}

export interface ElementBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BoardContextMenuPayload {
  clientX: number;
  clientY: number;
  viewPortPoint: Point;
  selectedElements: BoardElement[];
  hitElements: BoardElement[];
  targetElements: BoardElement[];
  hitElement?: BoardElement;
  isHitSelected: boolean;
}
