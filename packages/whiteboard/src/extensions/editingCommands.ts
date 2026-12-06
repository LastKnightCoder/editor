import {
  ARROW_TOOL_ID,
  FRAME_TOOL_ID,
  GEOMETRY_TOOL_ID,
  HAND_TOOL_ID,
  HANDWRITE_TOOL_ID,
  MIND_TOOL_ID,
  RICHTEXT_TOOL_ID,
  SELECT_TOOL_ID,
} from "../constants/tools";
import {
  alignElements,
  canMatchSize,
  canUngroupElements,
  commitElementChanges,
  copyElementStyle,
  dropSelectedDescendants,
  executeLayerOrderAction,
  flipElements,
  getFlipTargets,
  getArrangeTargets,
  getCommandTargets,
  getGroupUnavailableReason,
  getLayerOrderActionState,
  getLockTargets,
  getUnlockedTargets,
  groupElements,
  hasStyleClip,
  matchElementsSize,
  pasteElementStyle,
  toggleElementsLock,
  ungroupElements,
  type AlignKind,
} from "../utils";
import type Board from "../Board";
import { resolveBoardAccess } from "./access";
import type { WhiteboardAPI, WhiteboardCommand } from "./api";
import type { HotkeyCodeSpec } from "./hotkeys";
import { geometryItems } from "../components/Toolbar/Geometry/config";

/**
 * 通用编辑命令：组合、锁定、样式、排列与工具切换。
 * 让位规则（输入法、编辑中、演示态）由扩展运行时统一仲裁；选中对象的同键命令
 * （文档卡的 R「相关」）排在前面先执行。
 */

const ALIGN_KINDS: readonly AlignKind[] = ["left", "hcenter", "right", "top", "vcenter", "bottom"];
const LAYER_ACTIONS = {
  up: "move-up",
  down: "move-down",
  top: "move-top",
  bottom: "move-bottom",
} as const;
const LAYER_DISABLED = {
  up: "moveUpDisabled",
  down: "moveDownDisabled",
  top: "moveTopDisabled",
  bottom: "moveBottomDisabled",
} as const;

/** 单键切换工具；R / O 打开形状工具并预选矩形 / 圆形 */
const TOOL_KEYS: readonly {
  key: string;
  id: string;
  tool: string;
  options?: Record<string, unknown>;
}[] = [
  { key: "v", id: "select", tool: SELECT_TOOL_ID },
  { key: "h", id: "hand", tool: HAND_TOOL_ID },
  { key: "t", id: "text", tool: RICHTEXT_TOOL_ID },
  {
    key: "r",
    id: "rectangle",
    tool: GEOMETRY_TOOL_ID,
    options: { ...geometryItems.find(item => item.geometryType === "rectangle") },
  },
  {
    key: "o",
    id: "circle",
    tool: GEOMETRY_TOOL_ID,
    options: { ...geometryItems.find(item => item.geometryType === "circle") },
  },
  { key: "a", id: "arrow", tool: ARROW_TOOL_ID },
  { key: "f", id: "frame", tool: FRAME_TOOL_ID },
  { key: "p", id: "handwrite", tool: HANDWRITE_TOOL_ID },
  { key: "m", id: "mind", tool: MIND_TOOL_ID },
];

export const toolCommandId = (id: string) => `tau.tool.${id}`;

export function createEditingContributions(api: WhiteboardAPI) {
  let lastGeometry = geometryItems[0];
  api.onActiveToolChange((id, options) => {
    if (id !== GEOMETRY_TOOL_ID) return;
    const item = geometryItems.find(item => item.geometryType === options?.geometryType);
    if (item) lastGeometry = item;
  });
  const boardOf = (api: WhiteboardAPI): Board => resolveBoardAccess(api);
  const writable = (board: Board) => !board.readonly && board.captureSubmission()();
  const selected = getCommandTargets;

  const commands: WhiteboardCommand[] = [
    {
      id: "tau.selection.group",
      enabled: (api, payload) => {
        const board = boardOf(api);
        return writable(board) && !getGroupUnavailableReason(board, selected(board, payload));
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        groupElements(board, selected(board, payload));
      },
    },
    {
      id: "tau.selection.ungroup",
      enabled: (api, payload) => {
        const board = boardOf(api);
        return writable(board) && canUngroupElements(selected(board, payload));
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        ungroupElements(board, selected(board, payload));
      },
    },
    {
      id: "tau.selection.toggle-lock",
      enabled: (api, payload) => {
        const board = boardOf(api);
        return writable(board) && getLockTargets(board, selected(board, payload)).length > 0;
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        toggleElementsLock(board, selected(board, payload));
      },
    },
    {
      id: "tau.style.copy",
      enabled: (api, payload) => {
        const board = boardOf(api);
        return dropSelectedDescendants(board, selected(board, payload)).length === 1;
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        const [element] = dropSelectedDescendants(board, selected(board, payload));
        if (element) copyElementStyle(board, element);
      },
    },
    {
      id: "tau.style.paste",
      enabled: (api, payload) => {
        const board = boardOf(api);
        return (
          writable(board) &&
          hasStyleClip(board) &&
          getUnlockedTargets(board, selected(board, payload)).length > 0
        );
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        commitElementChanges(
          board,
          pasteElementStyle(board, getUnlockedTargets(board, selected(board, payload)))
        );
      },
    },
    ...ALIGN_KINDS.map((kind): WhiteboardCommand => ({
      id: `tau.arrange.align-${kind}`,
      enabled: (api, payload) => {
        const board = boardOf(api);
        return writable(board) && getArrangeTargets(board, selected(board, payload)).length > 1;
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        commitElementChanges(
          board,
          alignElements(board, getArrangeTargets(board, selected(board, payload)), kind)
        );
      },
    })),
    ...(["width", "height"] as const).map((dimension): WhiteboardCommand => ({
      id: `tau.arrange.match-${dimension}`,
      enabled: (api, payload) => {
        const board = boardOf(api);
        return writable(board) && canMatchSize(getArrangeTargets(board, selected(board, payload)));
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        commitElementChanges(
          board,
          matchElementsSize(getArrangeTargets(board, selected(board, payload)), dimension)
        );
      },
    })),
    ...(["horizontal", "vertical"] as const).map((axis): WhiteboardCommand => ({
      id: `tau.arrange.flip-${axis}`,
      enabled: (api, payload) => {
        const board = boardOf(api);
        return writable(board) && getFlipTargets(board, selected(board, payload)).length > 0;
      },
      execute: (api, payload) => {
        const board = boardOf(api);
        commitElementChanges(board, flipElements(board, selected(board, payload), axis));
      },
    })),
    ...(Object.keys(LAYER_ACTIONS) as (keyof typeof LAYER_ACTIONS)[]).map(
      (action): WhiteboardCommand => ({
        id: `tau.arrange.order-${action}`,
        enabled: (api, payload) => {
          const board = boardOf(api);
          const targets = getUnlockedTargets(board, selected(board, payload));
          return (
            writable(board) &&
            targets.length > 0 &&
            !getLayerOrderActionState(board, targets)[LAYER_DISABLED[action]]
          );
        },
        execute: (api, payload) => {
          const board = boardOf(api);
          executeLayerOrderAction(
            board,
            getUnlockedTargets(board, selected(board, payload)),
            LAYER_ACTIONS[action]
          );
        },
      })
    ),
    ...TOOL_KEYS.map(({ id, tool, options }): WhiteboardCommand => ({
      id: toolCommandId(id),
      enabled: api => {
        const board = boardOf(api);
        if (tool === SELECT_TOOL_ID || tool === HAND_TOOL_ID) {
          return (
            !board.presentationManager.isPresentationMode &&
            (tool === SELECT_TOOL_ID ||
              (board.extensions?.tools.some(entry => entry.id === tool) ?? false))
          );
        }
        return (
          !board.readonly && (board.extensions?.tools.some(entry => entry.id === tool) ?? false)
        );
      },
      execute: api => {
        boardOf(api).setActiveTool(tool, id === "rectangle" ? { ...lastGeometry } : options);
      },
    })),
  ];

  const hotkeys = [
    { key: "mod+g", command: "tau.selection.group" },
    { key: "mod+shift+g", command: "tau.selection.ungroup" },
    { key: "mod+shift+l", command: "tau.selection.toggle-lock" },
    { key: "mod+]", command: "tau.arrange.order-up" },
    { key: "mod+[", command: "tau.arrange.order-down" },
    ...TOOL_KEYS.map(({ key, id }) => ({ key, command: toolCommandId(id) })),
  ];

  // ⌥ 组合在 mac 上改写 event.key（⌥C → ç），按 event.code 登记
  const hotkeyCodes: (HotkeyCodeSpec & { command: string })[] = [
    { code: "KeyH", shift: true, command: "tau.arrange.flip-horizontal" },
    { code: "KeyV", shift: true, command: "tau.arrange.flip-vertical" },
    {
      code: "KeyC",
      mod: true,
      alt: true,
      shift: false,
      command: "tau.style.copy",
    },
    {
      code: "KeyV",
      mod: true,
      alt: true,
      shift: false,
      command: "tau.style.paste",
    },
    {
      code: "BracketRight",
      mod: true,
      alt: true,
      shift: false,
      command: "tau.arrange.order-top",
    },
    {
      code: "BracketLeft",
      mod: true,
      alt: true,
      shift: false,
      command: "tau.arrange.order-bottom",
    },
  ];

  return { commands, hotkeys, hotkeyCodes };
}
