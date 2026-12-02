import React from "react";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  ClipboardPaste,
  Copy,
  CopyPlus,
  FlipHorizontal2,
  FlipVertical2,
  Group,
  Layers,
  Lock,
  LockOpen,
  MousePointerClick,
  MoveHorizontal,
  MoveVertical,
  Paintbrush,
  Scissors,
  Trash2,
  Ungroup,
} from "lucide-react";
import { menuText } from "../menu-i18n";
import { FLIPPABLE_TYPES } from "../utils/tilt";
import type { WhiteboardMessageKey } from "../messages";
import { whiteboardT } from "../i18n-runtime";
import { detectHotkeyPlatform, formatHotkey } from "../utils/hotkeyFormat";
import type {
  Board,
  BoardElement,
  ContextMenuContext,
  MenuSection,
  PluginContextMenuItem,
} from "../types";
import {
  getArrangeTargets,
  getFlipTargets,
  hasLayoutManagedTransform,
  getGroupUnavailableReason,
  getLockTargets,
  getWholeGroupId,
  hasStyleClip,
  isElementLocked,
  isLockedOnBoard,
  dropSelectedDescendants,
} from "../utils";

const icon = (Icon: typeof Copy) => React.createElement(Icon, { size: 14 });

/** 编辑菜单里需要剪贴板插件完成的动作；其余动作执行已注册的命令 */
export interface EditMenuClipboard {
  copy(board: Board, elements: readonly BoardElement[]): void;
  cut(board: Board, elements: readonly BoardElement[]): void;
  paste(board: Board): void;
  remove(board: Board, elements: readonly BoardElement[]): void;
}

interface CommandItemSpec {
  key: string;
  label: WhiteboardMessageKey;
  icon: React.ReactNode;
  command: string;
  section?: MenuSection;
  subgroup?: string;
  priority: number;
  reason?: string | null;
}

/**
 * 通用编辑菜单：右键与浮动工具条「⋯」共用。分区固定为
 * 剪贴板 → 样式 → 排列 → 组合与锁定 →（类型专属）→ 输出与删除。
 */
export function buildEditMenu(
  context: ContextMenuContext,
  clipboard: EditMenuClipboard
): PluginContextMenuItem[] {
  const { board, targetElements } = context;
  const extensions = board.extensions;
  const t = (key: WhiteboardMessageKey) => whiteboardT(board, key);
  const shortcutOf = (command: string) => extensions?.api.getShortcut(command) ?? undefined;
  const payload = { elementIds: targetElements.map(element => element.id) };
  const commandItem = (spec: CommandItemSpec): PluginContextMenuItem => {
    const enabled = !spec.reason && (extensions?.isCommandEnabled(spec.command, payload) ?? false);
    return {
      key: spec.key,
      ...menuText(board, spec.label),
      icon: spec.icon,
      section: spec.section,
      subgroup: spec.subgroup,
      priority: spec.priority,
      shortcut: shortcutOf(spec.command),
      disabled: !enabled,
      disabledReason: spec.reason ?? undefined,
      onSelect: () => {
        void extensions?.execute(spec.command, payload).catch(() => {});
      },
    };
  };
  const writable = board.captureSubmission()();
  const pasteItem: PluginContextMenuItem = {
    key: "paste",
    ...menuText(board, "menus.edit.paste"),
    icon: icon(ClipboardPaste),
    section: "clipboard",
    priority: 12,
    shortcut: formatHotkey("mod+v", detectHotkeyPlatform()),
    disabled: !writable,
    onSelect: ctx => clipboard.paste(ctx.board),
  };

  if (targetElements.length === 0) {
    return [
      pasteItem,
      commandItem({
        key: "select-all",
        label: "menus.edit.selectAll",
        icon: icon(MousePointerClick),
        command: "tau.selection.select-all",
        section: "clipboard",
        priority: 13,
      }),
    ];
  }

  const targets = dropSelectedDescendants(board, [...targetElements]);
  const allLocked = targetElements.every(element => isLockedOnBoard(board, element));
  const lockedReason = allLocked ? t("menus.edit.reason.locked") : null;
  const arrangeCount = getArrangeTargets(board, [...targetElements]).length;
  const alignReason = lockedReason ?? (arrangeCount < 2 ? t("menus.edit.reason.count") : null);
  const groupReason = getGroupUnavailableReason(board, [...targetElements]);
  const wholeGroup = getWholeGroupId(board, targets);
  const lockTargets = getLockTargets(board, [...targetElements]);

  const align = (key: string, label: WhiteboardMessageKey, Icon: typeof Copy, priority: number) =>
    commandItem({
      key: `align-${key}`,
      label,
      icon: icon(Icon),
      command: `tau.arrange.align-${key}`,
      subgroup: "align",
      priority,
      reason: alignReason,
    });
  const order = (key: string, label: WhiteboardMessageKey, Icon: typeof Copy, priority: number) =>
    commandItem({
      key: `order-${key}`,
      label,
      icon: icon(Icon),
      command: `tau.arrange.order-${key}`,
      subgroup: "order",
      priority,
      reason: lockedReason,
    });

  const items: PluginContextMenuItem[] = [
    {
      key: "cut",
      ...menuText(board, "menus.edit.cut"),
      icon: icon(Scissors),
      section: "clipboard",
      priority: 10,
      shortcut: formatHotkey("mod+x", detectHotkeyPlatform()),
      disabled: !writable || allLocked,
      disabledReason: lockedReason ?? undefined,
      onSelect: ctx => clipboard.cut(ctx.board, ctx.targetElements),
    },
    {
      key: "copy",
      ...menuText(board, "menus.clipboard.copy"),
      icon: icon(Copy),
      section: "clipboard",
      priority: 11,
      shortcut: formatHotkey("mod+c", detectHotkeyPlatform()),
      onSelect: ctx => clipboard.copy(ctx.board, ctx.targetElements),
    },
    pasteItem,
    commandItem({
      key: "duplicate",
      label: "menus.edit.duplicate",
      icon: icon(CopyPlus),
      command: "tau.clipboard.duplicate",
      section: "clipboard",
      priority: 13,
    }),
    commandItem({
      key: "copy-style",
      label: "menus.edit.copyStyle",
      icon: icon(Paintbrush),
      command: "tau.style.copy",
      section: "style",
      priority: 20,
      reason: targets.length === 1 ? null : t("menus.edit.reason.single"),
    }),
    commandItem({
      key: "paste-style",
      label: "menus.edit.pasteStyle",
      icon: icon(Paintbrush),
      command: "tau.style.paste",
      section: "style",
      priority: 21,
      reason: lockedReason ?? (hasStyleClip(board) ? null : t("menus.edit.reason.noStyle")),
    }),
    {
      key: "arrange",
      ...menuText(board, "menus.edit.arrange"),
      icon: icon(Layers),
      section: "arrange",
      priority: 30,
      disabled: allLocked,
      onSelect: () => {},
      children: [
        order("top", "menus.clipboard.top", ArrowUpToLine, 0),
        order("up", "menus.clipboard.up", ArrowUp, 1),
        order("down", "menus.clipboard.down", ArrowDown, 2),
        order("bottom", "menus.clipboard.bottom", ArrowDownToLine, 3),
        align("left", "menus.edit.alignLeft", AlignStartVertical, 10),
        align("hcenter", "menus.edit.alignHCenter", AlignCenterVertical, 11),
        align("right", "menus.edit.alignRight", AlignEndVertical, 12),
        align("top", "menus.edit.alignTop", AlignStartHorizontal, 13),
        align("vcenter", "menus.edit.alignVCenter", AlignCenterHorizontal, 14),
        align("bottom", "menus.edit.alignBottom", AlignEndHorizontal, 15),
        ...(["width", "height"] as const).map((dimension, index) =>
          commandItem({
            key: `match-${dimension}`,
            label: dimension === "width" ? "menus.edit.matchWidth" : "menus.edit.matchHeight",
            icon: icon(dimension === "width" ? MoveHorizontal : MoveVertical),
            command: `tau.arrange.match-${dimension}`,
            subgroup: "size",
            priority: 20 + index,
            reason: alignReason,
          })
        ),
        ...(["horizontal", "vertical"] as const).map((axis, index) =>
          commandItem({
            key: `flip-${axis}`,
            label: axis === "horizontal" ? "menus.edit.flipHorizontal" : "menus.edit.flipVertical",
            icon: icon(axis === "horizontal" ? FlipHorizontal2 : FlipVertical2),
            command: `tau.arrange.flip-${axis}`,
            subgroup: "flip",
            priority: 30 + index,
            reason:
              lockedReason ??
              (getFlipTargets(board, [...targetElements]).length
                ? null
                : t(
                    hasLayoutManagedTransform(
                      board,
                      targets.filter(
                        element =>
                          FLIPPABLE_TYPES.has(element.type) && !isLockedOnBoard(board, element)
                      )
                    )
                      ? "menus.edit.reason.layoutTransform"
                      : "menus.edit.reason.flip"
                  )),
          })
        ),
      ],
    },
    wholeGroup
      ? commandItem({
          key: "ungroup",
          label: "menus.edit.ungroup",
          icon: icon(Ungroup),
          command: "tau.selection.ungroup",
          section: "structure",
          priority: 40,
          reason: lockedReason,
        })
      : commandItem({
          key: "group",
          label: "menus.edit.group",
          icon: icon(Group),
          command: "tau.selection.group",
          section: "structure",
          priority: 40,
          reason: groupReason ? t(`menus.edit.reason.${groupReason}` as const) : null,
        }),
  ];
  if (lockTargets.length > 0) {
    const unlock = lockTargets.every(isElementLocked);
    items.push(
      commandItem({
        key: "toggle-lock",
        label: unlock ? "menus.edit.unlock" : "menus.edit.lock",
        icon: icon(unlock ? LockOpen : Lock),
        command: "tau.selection.toggle-lock",
        section: "structure",
        priority: 41,
      })
    );
  }
  if (
    writable &&
    !board.presentationManager.isPresentationMode &&
    !board.presentationManager.isCreatingSequence
  ) {
    items.push({
      key: "delete",
      ...menuText(
        board,
        targets.length > 1 ? "menus.clipboard.deleteSelected" : "menus.clipboard.deleteElement"
      ),
      icon: icon(Trash2),
      section: "output",
      priority: 90,
      danger: true,
      shortcut:
        shortcutOf("tau.selection.delete") ?? formatHotkey("delete", detectHotkeyPlatform()),
      disabled: allLocked,
      disabledReason: lockedReason ?? undefined,
      onSelect: ctx => clipboard.remove(ctx.board, ctx.targetElements),
    });
  }
  return items;
}
