import React, { memo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  EyeOff,
  MoreHorizontal,
  Pin,
  PinOff,
  TriangleAlert,
} from "lucide-react";
import { Menu, ConfirmDialog } from "@tau/ui";

import { useDrag, useDrop, DropTargetMonitor, DragSourceMonitor } from "react-dnd";
import { ColumnDef } from "../../../types";
import type { DatabaseCommandsRuntime } from "../../../commands";
import { visibleCommands } from "../../../commands";
import PluginManager from "../../../PluginManager";
import CommandMenuItems from "../../../components/CommandMenuItems";
import classNames from "classnames";
import ColumnIcon from "../../../ColumnIcon";
import { useDatabaseI18n } from "../../../i18n";

const COLUMN_HEADER = "columnHeader";

interface ColumnHeaderProps {
  column: ColumnDef;
  width: number;
  onResizeStart: (columnId: string, startX: number, startWidth: number) => void;
  moveColumn: (columnId: string, targetId: string) => void;
  onEdit?: (columnId: string) => void; // 列编辑回调
  pluginManager?: PluginManager;
  theme: "light" | "dark";
  readonly: boolean;
  onDelete?: (columnId: string) => void;
  onHide?: (columnId: string) => void;
  allowEditColumn?: boolean;
  allowAddColumn?: boolean;
  allowDeleteColumn?: boolean; // 是否允许删除列，默认 true
  onInsertLeft?: (columnId: string, anchor: HTMLElement | null) => void;
  onInsertRight?: (columnId: string, anchor: HTMLElement | null) => void;
  /** 扩展命令运行时；扩展项排在「编辑」之后、「删除」之前，与内置项之间有分隔线 */
  commands?: DatabaseCommandsRuntime;
  /** 整列失效的原因（如关联的数据库已删除）；表头换成警示样式 */
  issue?: string | null;
  /** 点表头选中整列 */
  onSelect?: (columnId: string) => void;
  /** 这一列在当前多格选区里 */
  inRange?: boolean;
  /** 冻结吸左像素偏移；undefined 表示未冻结 */
  stickyLeft?: number;
  /** 是否是最后一列冻结列（水平滚动时绘制右侧分隔阴影） */
  isFreezeEdge?: boolean;
  /** 容器是否已发生水平滚动 */
  isScrolledX?: boolean;
  /** 菜单「冻结到此列」回调（传入时显示该菜单项） */
  onFreezeUpTo?: () => void;
  /** 菜单「取消冻结」回调（传入时显示该菜单项） */
  onUnfreeze?: () => void;
}

interface DragItem {
  id: string;
  type: string;
}

const ColumnHeader: React.FC<ColumnHeaderProps> = memo(
  ({
    column,
    issue,
    onSelect,
    inRange = false,
    width,
    onResizeStart,
    moveColumn,
    onEdit,
    pluginManager,
    readonly,
    onDelete,
    onHide,
    allowEditColumn = true,
    allowAddColumn = true,
    allowDeleteColumn = true,
    onInsertLeft,
    onInsertRight,
    commands,
    stickyLeft,
    isFreezeEdge = false,
    isScrolledX = false,
    onFreezeUpTo,
    onUnfreeze,
  }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const { t } = useDatabaseI18n();

    const handleResizeStart = useMemoizedFn((e: React.MouseEvent) => {
      if (readonly) return;
      e.preventDefault();
      e.stopPropagation();
      onResizeStart(column.id, e.clientX, width);
    });

    const onDoubleClick = useMemoizedFn((e: React.MouseEvent) => {
      if (!showEdit) return;
      e.preventDefault();
      e.stopPropagation();
      onEdit?.(column.id);
    });

    // 实现拖拽功能
    const [{ isDragging }, drag] = useDrag(
      () => ({
        type: COLUMN_HEADER,
        item: { id: column.id, type: COLUMN_HEADER },
        canDrag: () => {
          return !readonly;
        },
        collect: (monitor: DragSourceMonitor) => {
          const dragging = monitor.isDragging();
          return { isDragging: dragging };
        },
      }),
      [column.id, column.title, readonly]
    );

    // 实现拖放目标功能
    const [{ isOver, canDrop }, drop] = useDrop(
      () => ({
        accept: COLUMN_HEADER,
        collect: (monitor: DropTargetMonitor) => ({
          isOver: monitor.isOver(),
          canDrop: monitor.canDrop(),
        }),
        hover: (item: DragItem) => {
          if (!ref.current || readonly) {
            return;
          }
          // 如果拖到自己上面，不做任何操作
          if (item.id === column.id) {
            return;
          }

          // 只要拖到其他列上就立即移动，无需判断鼠标位置
          moveColumn(item.id, column.id);
        },
      }),
      [column.id, moveColumn, readonly]
    );

    drag(drop(ref));

    const columnCommands = commands
      ? visibleCommands(commands.definitions, "column", {
          api: commands.api,
          columnId: column.id,
        })
      : [];
    const showEdit = !readonly && !column.readonly && allowEditColumn;
    const showInsert =
      !readonly && !column.readonly && allowAddColumn && Boolean(onInsertLeft || onInsertRight);
    const showHide = !readonly && !column.isPrimary && Boolean(onHide);
    const showFreeze = !readonly && Boolean(onFreezeUpTo || onUnfreeze);
    const showCommands =
      !readonly && !column.readonly && columnCommands.length > 0 && Boolean(commands);
    const showDelete = !readonly && !column.readonly && !column.isPrimary && allowDeleteColumn;
    const hasMenu = showEdit || showInsert || showFreeze || showHide || showCommands || showDelete;
    const isFrozen = stickyLeft !== undefined;

    // 列标题样式
    const headerStyle: React.CSSProperties = {
      width: `${width}px`,
      minWidth: `${width}px`,
      maxWidth: `${width}px`,
      opacity: isDragging ? 0.5 : 1,
      ...(isFrozen ? { left: `${stickyLeft}px` } : {}),
    };

    return (
      <div
        ref={ref}
        data-frozen-col={isFrozen ? "true" : undefined}
        className={classNames(
          "border-line-2 box-border h-10 border-r p-0 select-none transition-[box-shadow,opacity,background-color,transform] duration-150 ease-linear",
          isFrozen ? "sticky z-[21] bg-surface" : "relative",
          isFreezeEdge &&
            isScrolledX &&
            "border-r-line-1 shadow-[4px_0_12px_-2px_rgba(24,22,19,0.09)]",
          {
            "z-30 cursor-grabbing opacity-50": isDragging,
            "bg-surface bg-[linear-gradient(var(--tau-accent-soft),var(--tau-accent-soft))]":
              isOver && canDrop && !isDragging,
          }
        )}
        onDoubleClick={onDoubleClick}
        style={headerStyle}
      >
        <div className="box-border flex h-full cursor-grab items-center px-2 py-2">
          <div
            className="flex h-full flex-1 cursor-pointer items-center overflow-hidden font-medium whitespace-nowrap"
            title={issue ? `${column.title} · ${issue}` : column.title}
            onClick={() => onSelect?.(column.id)}
          >
            {issue ? (
              <span className="text-warn mr-1.5 inline-flex items-center [&_svg]:size-[14px]">
                <TriangleAlert />
              </span>
            ) : (
              <ColumnIcon type={column.type} pluginManager={pluginManager} />
            )}
            <span
              className={classNames(
                "text-tau-sm flex h-full items-center truncate",
                issue ? "text-warn" : inRange ? "text-accent-text" : "text-ink-2"
              )}
            >
              {column.title}
            </span>
          </div>
          {hasMenu && (
            <Menu
              align="end"
              trigger={
                <button
                  type="button"
                  title={t("table.columnActions")}
                  className="text-ink-3 hover:bg-hover hover:text-ink-1 grid h-4 w-4 shrink-0 cursor-pointer place-items-center rounded-full"
                  onClick={e => e.stopPropagation()}
                >
                  <MoreHorizontal className="size-[14px]" strokeWidth={1.75} />
                </button>
              }
            >
              {showEdit && (
                <Menu.Item
                  onSelect={() => {
                    if (readonly) return;
                    onEdit?.(column.id);
                  }}
                >
                  {t("common.edit")}
                </Menu.Item>
              )}
              {showInsert && (
                <>
                  {showEdit && <Menu.Separator />}
                  {onInsertLeft && (
                    <Menu.Item onSelect={() => onInsertLeft(column.id, ref.current)}>
                      <span className="flex items-center gap-2">
                        <ArrowLeftToLine className="text-ink-2 size-3.5" strokeWidth={1.75} />
                        <span>{t("table.column.insertLeft")}</span>
                      </span>
                    </Menu.Item>
                  )}
                  {onInsertRight && (
                    <Menu.Item onSelect={() => onInsertRight(column.id, ref.current)}>
                      <span className="flex items-center gap-2">
                        <ArrowRightToLine className="text-ink-2 size-3.5" strokeWidth={1.75} />
                        <span>{t("table.column.insertRight")}</span>
                      </span>
                    </Menu.Item>
                  )}
                </>
              )}
              {showFreeze && (
                <>
                  {(showEdit || showInsert) && <Menu.Separator />}
                  {onFreezeUpTo && (
                    <Menu.Item onSelect={onFreezeUpTo}>
                      <span className="flex items-center gap-2">
                        <Pin className="text-ink-2 size-3.5" strokeWidth={1.75} />
                        <span>{t("table.freeze.upToHere")}</span>
                      </span>
                    </Menu.Item>
                  )}
                  {onUnfreeze && (
                    <Menu.Item onSelect={onUnfreeze}>
                      <span className="flex items-center gap-2">
                        <PinOff className="text-ink-2 size-3.5" strokeWidth={1.75} />
                        <span>{t("table.freeze.unfreeze")}</span>
                      </span>
                    </Menu.Item>
                  )}
                </>
              )}
              {showHide && (
                <>
                  {(showEdit || showInsert || showFreeze) && <Menu.Separator />}
                  <Menu.Item onSelect={() => onHide?.(column.id)}>
                    <span className="flex items-center gap-2">
                      <EyeOff className="text-ink-2 size-3.5" strokeWidth={1.75} />
                      <span>{t("table.column.hide")}</span>
                    </span>
                  </Menu.Item>
                </>
              )}
              {showCommands && commands && (
                <>
                  {(showEdit || showInsert || showFreeze || showHide) && <Menu.Separator />}
                  <CommandMenuItems
                    items={columnCommands}
                    api={commands.api}
                    columnId={column.id}
                  />
                </>
              )}
              {showDelete && (
                <>
                  {(showEdit || showInsert || showFreeze || showHide || showCommands) && (
                    <Menu.Separator />
                  )}
                  <Menu.Item
                    danger
                    onSelect={() => {
                      if (readonly) return;
                      setConfirmDelete(true);
                    }}
                  >
                    {t("common.delete")}
                  </Menu.Item>
                </>
              )}
            </Menu>
          )}
          <div
            className="hover:bg-hover absolute top-0 right-[-2px] h-full w-1 cursor-col-resize bg-transparent"
            onMouseDown={handleResizeStart}
          />
          <ConfirmDialog
            open={confirmDelete}
            onOpenChange={setConfirmDelete}
            title={t("table.columnDeleteTitle")}
            context={column.title}
            impact={t("table.columnDeleteImpact")}
            danger
            confirmText={t("common.confirm")}
            onConfirm={() => onDelete?.(column.id)}
          />
        </div>
      </div>
    );
  }
);

export default ColumnHeader;
