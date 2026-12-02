import type { WhiteboardData } from "./whiteboard-types";

/** 宿主编辑状态不进入作者元素的 data/schema，各字段独立合并。 */
export const WHITEBOARD_EDITING_STYLE_KEYS: Readonly<Record<string, string>> = {
  groupId: "host.whiteboard.groupId",
  locked: "host.whiteboard.locked",
  flipX: "host.whiteboard.flipX",
  flipY: "host.whiteboard.flipY",
};

export function whiteboardEditingFields(style: WhiteboardData) {
  const groupId = style[WHITEBOARD_EDITING_STYLE_KEYS.groupId];
  const locked = style[WHITEBOARD_EDITING_STYLE_KEYS.locked];
  const flipX = style[WHITEBOARD_EDITING_STYLE_KEYS.flipX];
  const flipY = style[WHITEBOARD_EDITING_STYLE_KEYS.flipY];
  return {
    ...(typeof groupId === "string" ? { groupId } : {}),
    ...(typeof locked === "boolean" ? { locked } : {}),
    ...(typeof flipX === "boolean" ? { flipX } : {}),
    ...(typeof flipY === "boolean" ? { flipY } : {}),
  };
}
