import { useEffect, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useMemoizedFn } from "ahooks";
import { isHotkey } from "is-hotkey";
import { isEditableTarget } from "@tau/ui";
import { Board, MindNodeElement } from "../../../types";
import { BoardUtil, MindUtil, PathUtil, isLockedOnBoard } from "../../../utils";
import { EditorRef } from "@tau/editor";
import { produce } from "immer";
import { getMindLayout, type MindArrowKey, type MindLayout } from "../../../utils/mind-layout";
import BoardOperations from "../../../utils/BoardOperations";
import type { MoveNodeOperation } from "../../../types/operation";
import { resolveBoardAccess } from "../../../extensions/access";
import type { WhiteboardAPI, WhiteboardCommand } from "../../../extensions/api";
import type { HotkeyCodeSpec } from "../../../extensions/hotkeys";
import { BOARD_TO_CONTAINER } from "../../../constants/map";
import {
  relationRemovals,
  removedNodeIds,
  startMindRelation,
  subtreeIds,
  withMindRelationRemovals,
} from "../../../utils/mindRelation";

// 定义快捷键处理器类型
type KeyHandler = (params: {
  board: Board;
  element: MindNodeElement;
  setIsEditing?: (isEditing: boolean) => void;
  editor: EditorRef | null;
  retainContent?: (contentId: number) => void;
}) => void;

// 定义快捷键配置
interface KeyboardConfig {
  [key: string]: KeyHandler;
}

/**
 * 添加子节点 (Tab键)
 */
const handleAddChild: KeyHandler = ({ board, element }) => {
  const oldRoot = MindUtil.getRoot(board, element);
  if (!oldRoot) return;

  const newRoot = MindUtil.addChild(oldRoot, element, undefined, undefined, board.getFontSize());
  if (!newRoot) return;

  const rootPath = PathUtil.getPathByElement(board, oldRoot);
  if (!rootPath) return;

  const ops = [
    ...BoardUtil.diffNode(oldRoot, newRoot, rootPath),
    {
      type: "set_selection" as const,
      properties: board.selection,
      newProperties: {
        selectArea: null,
        selectedElements: [],
      },
    },
  ];
  BoardUtil.normalizeOperations(ops);
  board.apply(ops);
};

/**
 * 添加兄弟节点 (Enter键)
 */
const handleAddSibling: KeyHandler = ({ board, element }) => {
  const oldRoot = MindUtil.getRoot(board, element);
  if (!oldRoot) return;

  const newRoot = MindUtil.addSibling(oldRoot, element, undefined, board.getFontSize());
  if (!newRoot) return;

  const rootPath = PathUtil.getPathByElement(board, oldRoot);
  if (!rootPath) return;

  const ops = [
    ...BoardUtil.diffNode(oldRoot, newRoot, rootPath),
    {
      type: "set_selection" as const,
      properties: board.selection,
      newProperties: {
        selectArea: null,
        selectedElements: [],
      },
    },
  ];
  BoardUtil.normalizeOperations(ops);
  board.apply(ops);
};

/**
 * 在前面添加兄弟节点 (Shift+Enter键)
 */
const handleAddSiblingBefore: KeyHandler = ({ board, element }) => {
  const oldRoot = MindUtil.getRoot(board, element);
  if (!oldRoot) return;

  const newRoot = MindUtil.addSiblingBefore(oldRoot, element);
  if (!newRoot) return;

  const rootPath = PathUtil.getPathByElement(board, oldRoot);
  if (!rootPath) return;

  const ops = [
    ...BoardUtil.diffNode(oldRoot, newRoot, rootPath),
    {
      type: "set_selection" as const,
      properties: board.selection,
      newProperties: {
        selectArea: null,
        selectedElements: [],
      },
    },
  ];
  BoardUtil.normalizeOperations(ops);
  board.apply(ops);
};

/**
 * 删除节点 (Backspace键)
 */
const handleDeleteNode: KeyHandler = ({ board, element }) => {
  if (MindUtil.isRoot(element)) {
    const rootPath = PathUtil.getPathByElement(board, element);
    if (!rootPath) return;
    board.apply([
      ...relationRemovals(board, subtreeIds([element])),
      { type: "remove_node", path: rootPath, node: element },
    ]);
  } else {
    const oldRoot = MindUtil.getRoot(board, element);
    if (!oldRoot) return;

    // 获取父节点和当前节点在父节点中的索引，用于删除后选择合适的节点
    const parent = MindUtil.getParent(oldRoot, element);
    if (!parent) return;
    const currentIndex = parent.children.findIndex(child => child.id === element.id);

    // 确定删除后要选择的节点
    let nodeToSelect: MindNodeElement | null = null;

    // 优先选择下一个兄弟节点
    if (currentIndex < parent.children.length - 1) {
      nodeToSelect = parent.children[currentIndex + 1];
    }
    // 其次选择上一个兄弟节点
    else if (currentIndex > 0) {
      nodeToSelect = parent.children[currentIndex - 1];
    }
    // 最后选择父节点
    else {
      nodeToSelect = parent;
    }

    const newRoot = MindUtil.deleteNode(oldRoot, element);
    if (!newRoot) return;

    const rootPath = PathUtil.getPathByElement(board, oldRoot);
    if (!rootPath) return;

    const ops = [
      ...BoardUtil.diffNode(oldRoot, newRoot, rootPath),
      {
        type: "set_selection" as const,
        properties: board.selection,
        newProperties: {
          selectArea: null,
          selectedElements: nodeToSelect ? [nodeToSelect] : [],
        },
      },
    ];
    BoardUtil.normalizeOperations(ops);
    board.apply([...ops, ...relationRemovals(board, removedNodeIds(oldRoot, newRoot))]);
  }
};

const select = (board: Board, node: MindNodeElement) =>
  board.apply({
    type: "set_selection",
    properties: board.selection,
    newProperties: { selectArea: null, selectedElements: [node] },
  });

/** 同组兄弟：双向布局只看同侧，单向布局整组 */
const siblingGroup = (layout: MindLayout, parent: MindNodeElement, node: MindNodeElement) => {
  // 概要不参与兄弟排布，在概要之间切换
  const pool = parent.children.filter(
    child => MindUtil.isSummary(child) === MindUtil.isSummary(node)
  );
  return layout.sides.length > 1 && parent.level === 1
    ? pool.filter(child => child.direction === node.direction)
    : pool;
};

/**
 * 方向键：语义（去子节点 / 回父节点 / 上一个 / 下一个同级）由布局决定，
 * 组织结构图里 ↓ 去子节点、← → 在主分支间移动。
 */
const handleNavigate =
  (key: MindArrowKey): KeyHandler =>
  ({ board, element }) => {
    const root = MindUtil.getRoot(board, element);
    if (!root) return;
    const layout = getMindLayout(root);
    const role = layout.navigate(element, key);
    if (!role) return;

    if (role === "child") {
      const visible = MindUtil.stackChildren(element);
      // 思维导图根节点按键决定去哪一侧
      const candidates =
        layout.sides.length > 1 && MindUtil.isRoot(element)
          ? visible.filter(child => child.direction === key)
          : visible;
      if (candidates[0]) select(board, candidates[0]);
      return;
    }

    const parent = MindUtil.getParent(root, element);
    if (!parent) return;
    if (role === "parent") {
      select(board, parent);
      return;
    }

    const group = siblingGroup(layout, parent, element);
    const index = group.findIndex(child => child.id === element.id);
    const target = group[role === "prev" ? index - 1 : index + 1];
    if (target) {
      select(board, target);
      return;
    }
    // 组首按「上一个」回到父节点；组尾按「下一个」跳到父节点的下一个同级（与原行为一致）
    if (role === "prev") {
      select(board, parent);
      return;
    }
    if (MindUtil.isRoot(parent)) return;
    const grandParent = MindUtil.getParent(root, parent);
    if (!grandParent) return;
    const parentGroup = siblingGroup(layout, grandParent, parent);
    const next = parentGroup[parentGroup.findIndex(child => child.id === parent.id) + 1];
    if (next) select(board, next);
  };

/**
 * 进入编辑状态 (Space键)
 */
const handleEnterEditMode: KeyHandler = ({ setIsEditing, editor, board, element }) => {
  if (setIsEditing) {
    if (!board.isEditingElements.includes(element.id)) {
      board.isEditingElements.push(element.id);
    }
    setIsEditing(true);
    setTimeout(() => {
      editor?.focus();
    }, 100);
    board.apply(
      [
        {
          type: "set_selection",
          properties: board.selection,
          newProperties: {
            selectArea: null,
            selectedElements: [],
          },
        },
      ],
      false
    );
  }
};

/**
 * 向上移动节点位置 (Mod+ArrowUp)
 */
const handleMoveNodeUp: KeyHandler = ({ board, element }) => {
  if (MindUtil.isRoot(element)) return;

  const oldRoot = MindUtil.getRoot(board, element);
  if (!oldRoot) return;

  const newRoot = MindUtil.moveNodeUp(oldRoot, element);
  if (!newRoot) return;

  const rootPath = PathUtil.getPathByElement(board, oldRoot);
  if (!rootPath) return;

  const ops = BoardUtil.diffNode(oldRoot, newRoot, rootPath);
  BoardUtil.normalizeOperations(ops);
  board.apply(ops);
};

/**
 * 向下移动节点位置 (Mod+ArrowDown)
 */
const handleMoveNodeDown: KeyHandler = ({ board, element }) => {
  if (MindUtil.isRoot(element)) return; // Root node cannot be moved

  const oldRoot = MindUtil.getRoot(board, element);
  if (!oldRoot) return;

  const newRoot = MindUtil.moveNodeDown(oldRoot, element);
  if (!newRoot) return; // Already last or no parent

  const rootPath = PathUtil.getPathByElement(board, oldRoot);
  if (!rootPath) return;

  const ops = BoardUtil.diffNode(oldRoot, newRoot, rootPath);
  BoardUtil.normalizeOperations(ops);
  board.apply(ops);
};

/**
 * 切换方向 (Ctrl+ArrowLeft / Ctrl+ArrowRight)
 */
const handleToggleDirection =
  (dir: "left" | "right"): KeyHandler =>
  ({ board, element }) => {
    if (element.level !== 2) return;
    if (element.direction === dir) return;
    const oldRoot = MindUtil.getRoot(board, element);
    if (!oldRoot || getMindLayout(oldRoot).sides.length < 2) return;
    // 找到当前节点并修改 direction
    const changeedDirectionRoot = produce(oldRoot, draft => {
      const node = MindUtil.findNodeInTree(draft, element.id);
      if (node) node.direction = dir;
    });
    const newRoot = MindUtil.layout(changeedDirectionRoot);
    if (!newRoot) return;
    const rootPath = PathUtil.getPathByElement(board, oldRoot);
    if (!rootPath) return;
    const ops = [
      ...BoardUtil.diffNode(oldRoot, newRoot, rootPath),
      {
        type: "set_selection" as const,
        properties: board.selection,
        newProperties: {
          selectArea: null,
          selectedElements: [MindUtil.findNodeInTree(newRoot, element.id) || element],
        },
      },
    ];
    BoardUtil.normalizeOperations(ops);
    board.apply(ops);
  };

/** 整树替换后写一次操作；selectId 给出时把选区落到新树里的该节点 */
const commitRoot = (
  board: Board,
  oldRoot: MindNodeElement,
  newRoot: MindNodeElement | null | undefined,
  selectId?: string,
  move?: MoveNodeOperation
) => {
  if (!newRoot) return false;
  const rootPath = PathUtil.getPathByElement(board, oldRoot);
  if (!rootPath) return false;
  const selected = selectId ? MindUtil.findNodeInTree(newRoot, selectId) : null;
  const before = move
    ? PathUtil.getElement(BoardOperations.applyToChildren(board.children, [move]), rootPath)
    : oldRoot;
  if (!before) return false;
  const ops = [
    ...(move ? [move] : []),
    ...BoardUtil.diffNode(before, newRoot, rootPath),
    ...(selected
      ? [
          {
            type: "set_selection" as const,
            properties: board.selection,
            newProperties: { selectArea: null, selectedElements: [selected] },
          },
        ]
      : []),
  ];
  board.apply(withMindRelationRemovals(board, ops));
  return true;
};

const withRoot =
  (
    change: (
      root: MindNodeElement,
      element: MindNodeElement,
      board: Board,
      params: Parameters<KeyHandler>[0]
    ) => void
  ): KeyHandler =>
  params => {
    const root = MindUtil.getRoot(params.board, params.element);
    if (root) change(root, params.element, params.board, params);
  };

/** Mod+.：收起 / 展开选中节点 */
const handleToggleCollapsed = withRoot((root, element, board) =>
  commitRoot(board, root, MindUtil.toggleCollapsed(root, element.id), element.id)
);

/** Mod+Shift+.：展开选中节点下的全部层级 */
const handleExpandAll = withRoot((root, element, board) =>
  commitRoot(board, root, MindUtil.expandAll(root, element.id), element.id)
);

/** Alt+数字：整张导图展开到第 N 层；选中节点被收进去时改选它在第 N 层的祖先 */
const handleExpandToLevel = (depth: number) =>
  withRoot((root, element, board) => {
    let selectId = element.id;
    if (depth > 0 && element.level > depth) {
      let current: MindNodeElement | null = element;
      while (current && current.level > depth) current = MindUtil.getParent(root, current);
      if (current) selectId = current.id;
    }
    commitRoot(board, root, MindUtil.expandToLevel(root, depth), selectId);
  });

/** Shift+Tab：升一级，变成父节点的下一个同级 */
const handlePromote = withRoot((root, element, board) => {
  const path = PathUtil.getPathByElement(board, element);
  const parent = MindUtil.getParent(root, element);
  if (!path || !parent || MindUtil.isRoot(parent)) return;
  const parentPath = path.slice(0, -1);
  commitRoot(board, root, MindUtil.promote(root, element.id), element.id, {
    type: "move_node",
    path,
    newPath: [...parentPath.slice(0, -1), parentPath[parentPath.length - 1] + 1],
  });
});

/** Mod+D：复制整个分支放在后面，选中副本 */
const handleDuplicate = withRoot((root, element, board, { retainContent }) => {
  const result = MindUtil.duplicate(root, element.id);
  if (!result || !commitRoot(board, root, result.root, result.copy.id)) return;
  // 本机模式下笔记按引用计数，副本多引用一次；协作文档里由实体引用自行管理
  if (board.document || !retainContent) return;
  MindUtil.dfs(result.copy, {
    before: node => {
      if (node.contentId) retainContent(node.contentId);
    },
  });
});

/** 选中的导图节点（多选时按选区顺序） */
const selectedMindIds = (board: Board) =>
  (board.selection.selectedElements ?? [])
    .filter(selected => selected.type === "mind-node")
    .map(selected => selected.id);

/** Mod+Shift+S：给选中的相邻同级节点加概要，进入概要编辑 */
const handleAddSummary = withRoot((root, _element, board, { setIsEditing }) => {
  const result = MindUtil.addSummary(root, selectedMindIds(board), [
    { type: "paragraph", children: [{ type: "formatted", text: "概要" }] },
  ] as MindNodeElement["text"]);
  if (result && commitRoot(board, root, result.root, result.summaryId)) setIsEditing?.(false);
});

/** Mod+Shift+B：给选中的相邻同级节点加外框 */
const handleAddBoundary = withRoot((root, element, board) => {
  const result = MindUtil.addBoundary(root, selectedMindIds(board));
  if (result) commitRoot(board, root, result.root, element.id);
});

/** Mod+L：从选中节点开始画联系线，点另一个节点完成 */
const handleStartRelation: KeyHandler = ({ board, element }) => {
  if (!board.readonly) startMindRelation(board, element.id);
};

/** 多选相邻同级节点时也生效的快捷键，由选区里第一个节点处理 */
const MULTI_SELECT_KEYBOARD_CONFIG: KeyboardConfig = {
  "mod+shift+s": handleAddSummary,
  "mod+shift+b": handleAddBoundary,
};

const LOCKED_NAVIGATION_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

// 非编辑状态下的快捷键配置
const NON_EDITING_KEYBOARD_CONFIG: KeyboardConfig = {
  "mod+arrowup": handleMoveNodeUp,
  "mod+arrowdown": handleMoveNodeDown,
  "mod+arrowleft": handleToggleDirection("left"),
  "mod+arrowright": handleToggleDirection("right"),
  tab: handleAddChild,
  enter: handleAddSibling,
  "shift+enter": handleAddSiblingBefore,
  backspace: handleDeleteNode,
  delete: handleDeleteNode,
  arrowup: handleNavigate("up"),
  arrowdown: handleNavigate("down"),
  arrowleft: handleNavigate("left"),
  arrowright: handleNavigate("right"),
  "shift+tab": handlePromote,
  "mod+d": handleDuplicate,
  "mod+.": handleToggleCollapsed,
  "mod+shift+.": handleExpandAll,
  "mod+l": handleStartRelation,
  "alt+0": handleExpandToLevel(0),
  ...Object.fromEntries([1, 2, 3, 4, 5].map(depth => [`alt+${depth}`, handleExpandToLevel(depth)])),
};

// 编辑状态下的快捷键配置
const handleFinishEditing: KeyHandler = ({ setIsEditing, element, board }) => {
  if (setIsEditing) {
    board.isEditingElements = board.isEditingElements.filter(id => id !== element.id);
    setIsEditing(false);
    // 触发重新布局
    const root = MindUtil.getRoot(board, element);
    if (root) {
      const newRoot = MindUtil.layout(root);
      const rootPath = PathUtil.getPathByElement(board, root);
      if (rootPath) {
        const ops = [
          ...BoardUtil.diffNode(root, newRoot, rootPath),
          {
            type: "set_selection" as const,
            properties: board.selection,
            newProperties: {
              selectArea: null,
              selectedElements: [element],
            },
          },
        ];
        BoardUtil.normalizeOperations(ops);
        board.apply(ops);
      }
    }
    // 编辑器切为只读前交还画布焦点，避免后续快捷键落到 body。
    BOARD_TO_CONTAINER.get(board)?.focus({ preventScroll: true });
  }
};

const EDITING_KEYBOARD_CONFIG: KeyboardConfig = {
  enter: handleFinishEditing,
  escape: handleFinishEditing,
  delete: () => {
    // 阻止事件冒泡
  },
};

const NON_EDITING_NAVIGATION_KEYS = new Set(["arrowup", "arrowdown", "arrowleft", "arrowright"]);

/**
 * 供 tau.mind 扩展统一注册的非编辑态思维导图快捷键（O(1) 仲裁，自动享受焦点/输入法/浮层/只读守卫）。
 */
export function createMindKeyboardContributions(retainContent?: (contentId: number) => void): {
  commands: WhiteboardCommand[];
  hotkeys: { key: string; command: string }[];
  hotkeyCodes: (HotkeyCodeSpec & { command: string })[];
} {
  const boardOf = (api: WhiteboardAPI): Board => resolveBoardAccess(api);
  const singleMind = (board: Board): MindNodeElement | null => {
    const selected = board.selection.selectedElements;
    if (selected.length !== 1 || selected[0].type !== "mind-node") return null;
    return selected[0] as MindNodeElement;
  };
  const firstSelectedMind = (board: Board): MindNodeElement | null => {
    const first = board.selection.selectedElements[0];
    return first?.type === "mind-node" ? (first as MindNodeElement) : null;
  };
  const canMutate = (board: Board, node: MindNodeElement | null): node is MindNodeElement =>
    Boolean(
      node && !board.readonly && board.captureSubmission()() && !isLockedOnBoard(board, node)
    );

  const commands: WhiteboardCommand[] = [];
  const hotkeys: { key: string; command: string }[] = [];
  const hotkeyCodes: (HotkeyCodeSpec & { command: string })[] = [];

  for (const [key, handler] of Object.entries(MULTI_SELECT_KEYBOARD_CONFIG)) {
    const commandId = `tau.mind.multi.${key.replace(/[^a-z0-9]+/gi, "-")}`;
    commands.push({
      id: commandId,
      enabled: api => {
        const board = boardOf(api);
        return canMutate(board, firstSelectedMind(board));
      },
      execute: api => {
        const board = boardOf(api);
        const node = firstSelectedMind(board);
        if (!canMutate(board, node)) return;
        handler({ board, element: node, editor: null, retainContent });
      },
    });
    hotkeys.push({ key, command: commandId });
  }

  for (const [key, handler] of Object.entries(NON_EDITING_KEYBOARD_CONFIG)) {
    const commandId = `tau.mind.key.${key.replace(/[^a-z0-9]+/gi, "-")}`;
    const isNav = NON_EDITING_NAVIGATION_KEYS.has(key);
    commands.push({
      id: commandId,
      enabled: api => {
        const board = boardOf(api);
        const node = singleMind(board);
        if (!node) return false;
        return isNav ? true : canMutate(board, node);
      },
      execute: api => {
        const board = boardOf(api);
        const node = singleMind(board);
        if (!node) return;
        if (!isNav && !canMutate(board, node)) return;
        handler({ board, element: node, editor: null, retainContent });
      },
    });
    hotkeys.push({ key, command: commandId });
    if (key === "mod+.") {
      hotkeyCodes.push({ code: "Period", mod: true, shift: false, alt: false, command: commandId });
    } else if (key === "mod+shift+.") {
      hotkeyCodes.push({ code: "Period", mod: true, shift: true, alt: false, command: commandId });
    } else if (/^alt\+[0-5]$/.test(key)) {
      const digit = key.slice(4);
      hotkeyCodes.push({
        code: `Digit${digit}`,
        mod: false,
        shift: false,
        alt: true,
        command: commandId,
      });
    }
  }

  return { commands, hotkeys, hotkeyCodes };
}

/**
 * 思维导图节点键盘导航和快捷键处理Hook
 */
export const useMindNodeKeyboardNavigation = (
  board: Board,
  element: MindNodeElement,
  isSelected: boolean,
  isEditing: boolean,
  setIsEditing: (isEditing: boolean) => void,
  editor: EditorRef | null,
  retainContent?: (contentId: number) => void
) => {
  const enterEdit = useMemoizedFn((id: string) => {
    if (id !== element.id || board.readonly || isLockedOnBoard(board, element)) return;
    handleEnterEditMode({ board, element, setIsEditing, editor, retainContent });
  });
  useEffect(() => {
    board.on("tau.mind.edit", enterEdit);
    return () => board.off("tau.mind.edit", enterEdit);
  }, [board, enterEdit]);

  const handleEditingKeyDown = useMemoizedFn((e: ReactKeyboardEvent | KeyboardEvent) => {
    if (!isEditing) return;
    const native = "nativeEvent" in e ? e.nativeEvent : e;
    if (native.isComposing) return;
    for (const [hotkey, handler] of Object.entries(EDITING_KEYBOARD_CONFIG)) {
      if (hotkey === "delete") continue;
      if (hotkey === "escape" && e.defaultPrevented) continue;
      if (isHotkey(hotkey, native)) {
        e.stopPropagation();
        e.preventDefault();
        handler({ board, element, setIsEditing, editor });
        return;
      }
    }
  });

  const handleKeyDown = useMemoizedFn((e: KeyboardEvent) => {
    if (board.presentationManager.isPresentationMode) return;
    if (isEditing) {
      handleEditingKeyDown(e);
      return;
    }
    if (e.isComposing || isEditableTarget(e.target)) return;
    const lockedOrReadonly = board.readonly || isLockedOnBoard(board, element);
    // 锁定或只读导图只保留无修饰方向键在节点间移动
    if (lockedOrReadonly) {
      if (!LOCKED_NAVIGATION_KEYS.has(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
        return;
    }
    const onlyOneSelected =
      board.selection.selectedElements && board.selection.selectedElements.length === 1;

    if (
      !lockedOrReadonly &&
      isSelected &&
      board.selection.selectedElements?.[0]?.id === element.id
    ) {
      for (const [hotkey, handler] of Object.entries(MULTI_SELECT_KEYBOARD_CONFIG)) {
        if (isHotkey(hotkey, e)) {
          e.stopImmediatePropagation();
          e.preventDefault();
          handler({ board, element, setIsEditing, editor, retainContent });
          return;
        }
      }
    }
    if (isSelected && onlyOneSelected) {
      for (const [hotkey, handler] of Object.entries(NON_EDITING_KEYBOARD_CONFIG)) {
        if (isHotkey(hotkey, e)) {
          e.stopImmediatePropagation();
          e.preventDefault();
          handler({ board, element, setIsEditing, editor, retainContent });
          return;
        }
      }
    }
  });

  return { handleKeyDown, handleEditingKeyDown };
};
