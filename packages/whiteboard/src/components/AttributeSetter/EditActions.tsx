import { useContext } from "react";
import { Ellipsis, Lock, LockOpen } from "lucide-react";
import { useWhiteboardI18n } from "../../i18n";
import { useBoard } from "../../hooks";
import { AttrBarContext, ChromeButton, ChromeGap } from "../../chrome";
import { PointUtil } from "../../utils";
import type { BoardElement } from "../../types";

/** 浮动工具条最右的「⋯」：打开与右键相同的编辑菜单，锚在按钮下方 */
export function MoreMenuButton({ elements }: { elements: BoardElement[] }) {
  const board = useBoard();
  const { t } = useWhiteboardI18n();
  const { side } = useContext(AttrBarContext);
  return (
    <ChromeButton
      label={t("menus.edit.more")}
      tooltipPlacement={side}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const clientX = rect.left;
        const clientY = rect.bottom + 6;
        const viewPortPoint = PointUtil.screenToViewPort(board, clientX, clientY);
        if (!viewPortPoint) return;
        board.emit("internal:context-menu", {
          clientX,
          clientY,
          viewPortPoint,
          selectedElements: [...board.selection.selectedElements],
          hitElements: [],
          targetElements: elements,
          isHitSelected: true,
        });
      }}
    >
      <Ellipsis strokeWidth={1.75} />
    </ChromeButton>
  );
}

/** 锁定按钮：选区里有可锁定的元素才出现 */
export function LockButton() {
  const board = useBoard();
  const { t } = useWhiteboardI18n();
  const { side } = useContext(AttrBarContext);
  const command = "tau.selection.toggle-lock";
  if (!board.extensions?.isCommandEnabled(command)) return null;
  return (
    <ChromeButton
      label={t("menus.edit.lock")}
      kbd={board.extensions.api.getShortcut(command) ?? undefined}
      tooltipPlacement={side}
      onClick={() => {
        void board.extensions?.execute(command).catch(() => {});
      }}
    >
      <Lock strokeWidth={1.75} />
    </ChromeButton>
  );
}

/** 全部选中元素都已锁定：工具条只剩状态与解锁 */
export function LockedBar() {
  const board = useBoard();
  const { t } = useWhiteboardI18n();
  const { side } = useContext(AttrBarContext);
  const shortcut = board.extensions?.api.getShortcut("tau.selection.toggle-lock");
  return (
    <>
      <span className="text-ink-3 flex items-center gap-1.5 pr-1.5 pl-2 text-[12.5px]">
        <Lock size={14} strokeWidth={1.75} />
        {t("menus.edit.locked")}
      </span>
      <ChromeButton
        label={t("menus.edit.unlock")}
        kbd={shortcut ?? undefined}
        tooltipPlacement={side}
        onClick={() => {
          void board.extensions?.execute("tau.selection.toggle-lock").catch(() => {});
        }}
      >
        <LockOpen strokeWidth={1.75} />
      </ChromeButton>
      <ChromeGap />
    </>
  );
}
