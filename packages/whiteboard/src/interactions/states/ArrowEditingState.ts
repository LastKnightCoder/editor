import { isEqual, throttle } from "lodash";
import type Board from "../../Board";
import type { ArrowElement, Operation, Point, Selection } from "../../types";
import { BoardUtil, PathUtil, PointUtil } from "../../utils";
import { releaseBoardPointer } from "../../utils/events";
import type { InteractionState } from "../InteractionState";

export interface ArrowEditCallbacks {
  update(
    original: ArrowElement,
    last: ArrowElement,
    start: Point,
    point: Point,
    event: PointerEvent
  ): ArrowElement;
  onEnd?(): void;
}

const EDITED_KEYS = ["points", "waypoints", "source", "target"] as const;
const DRAG_START_PX = 2;
let nextGesture = 0;

/** 箭头端点与线段编辑共用身份校验、文档手势和取消回滚。 */
export class ArrowEditingState implements InteractionState {
  readonly name = "arrow-editing";
  isFinished = false;
  private committed = false;
  private moved = false;
  private lastEvent?: PointerEvent;
  private last: ArrowElement;
  private selection: Selection;
  private readonly group = `arrow-edit:${++nextGesture}`;
  private readonly move = throttle((event: PointerEvent) => this.update(event), 16);

  constructor(
    private board: Board,
    private event: PointerEvent,
    private original: ArrowElement,
    private start: Point,
    private callbacks: ArrowEditCallbacks
  ) {
    this.last = original;
    this.selection = board.selection;
    board.on("element:remove", this.handleRemoval);
  }

  private handleRemoval = () => {
    if (!BoardUtil.getElementById(this.board, this.original.id))
      this.board.interactions.cancelArrowEdit();
  };

  private current() {
    const arrow = BoardUtil.getElementById(this.board, this.original.id);
    return arrow?.type === "arrow" && !arrow.locked && this.board.captureSubmission(arrow)()
      ? (arrow as ArrowElement)
      : null;
  }

  private operation(before: ArrowElement, after: ArrowElement): Operation[] {
    const current = BoardUtil.getElementById(this.board, this.original.id);
    const path = current?.type === "arrow" && PathUtil.getPathByElement(this.board, current);
    if (!path) return [];
    const properties: Record<string, unknown> = {},
      newProperties: Record<string, unknown> = {};
    for (const key of EDITED_KEYS) {
      if (isEqual(before[key], after[key])) continue;
      properties[key] = before[key];
      newProperties[key] = after[key];
    }
    return Object.keys(newProperties).length
      ? [{ type: "set_node", path, properties, newProperties }]
      : [];
  }

  private update(event: PointerEvent) {
    if (this.isFinished) return;
    const current = this.current();
    if (!current) {
      this.board.interactions.cancelArrowEdit();
      return;
    }
    if (!this.moved) {
      if (
        Math.hypot(event.clientX - this.event.clientX, event.clientY - this.event.clientY) <
        DRAG_START_PX
      )
        return;
      this.moved = true;
    }
    const point = PointUtil.screenToViewPort(this.board, event.clientX, event.clientY);
    if (!point) return;
    try {
      const next = this.callbacks.update(this.original, this.last, this.start, point, event);
      const operations = this.operation(current, next);
      this.last = next;
      if (!operations.length) return;
      this.board.apply(
        [
          ...operations,
          {
            type: "set_selection",
            properties: this.board.selection,
            newProperties: { selectArea: null, selectedElements: [next] },
          },
        ],
        false
      );
    } catch (error) {
      this.board.interactions.cancelArrowEdit();
      throw error;
    }
  }

  onPointerMove(event: PointerEvent) {
    if (event.pointerId !== this.event.pointerId || this.isFinished || this.lastEvent === event)
      return true;
    this.lastEvent = event;
    this.move(event);
    return true;
  }
  onGlobalPointerMove(event: PointerEvent) {
    return this.onPointerMove(event);
  }
  onPointerUp(event: PointerEvent) {
    if (event.pointerId !== this.event.pointerId) return true;
    this.move.cancel();
    this.update(event);
    if (this.isFinished) return true;
    const operations = this.operation(this.original, this.last);
    if (!operations.length) {
      this.board.interactions.cancelArrowEdit();
      return true;
    }
    if (!this.board.document) this.board.apply(operations, true, this.group);
    this.committed = true;
    this.isFinished = true;
    return true;
  }
  onGlobalPointerUp(event: PointerEvent) {
    return this.onPointerUp(event);
  }
  onGlobalPointerCancel(event: PointerEvent) {
    if (event.pointerId === this.event.pointerId) this.board.interactions.cancelArrowEdit();
    return true;
  }
  onKeyDown(event: KeyboardEvent) {
    if (
      event.key === "Escape" ||
      ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z")
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.board.interactions.cancelArrowEdit();
    }
    return true;
  }
  onExit() {
    this.isFinished = true;
    this.move.cancel();
    this.board.off("element:remove", this.handleRemoval);
    try {
      if (!this.committed && !this.board.document) {
        const current = BoardUtil.getElementById(this.board, this.original.id);
        if (current?.type === "arrow")
          this.board.apply(this.operation(this.last, this.original), false);
        this.board.apply(
          {
            type: "set_selection",
            properties: this.board.selection,
            newProperties: {
              ...this.selection,
              selectedElements: this.selection.selectedElements.flatMap(element => {
                const latest = BoardUtil.getElementById(this.board, element.id);
                return latest ? [latest] : [];
              }),
            },
          },
          false
        );
      }
    } finally {
      try {
        this.callbacks.onEnd?.();
      } finally {
        releaseBoardPointer(this.board, this.event);
      }
    }
  }
}
