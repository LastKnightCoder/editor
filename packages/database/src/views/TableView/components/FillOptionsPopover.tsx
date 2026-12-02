import React, { useState } from "react";
import { ArrowDownToLine, Check, ChevronDown } from "lucide-react";
import { Menu, cn } from "@tau/ui";
import type { FillMode } from "../../../core/fill";
import { useDatabaseI18n } from "../../../i18n";

export interface FillOptionsButtonProps {
  position: { left: number; top: number } | null;
  mode: FillMode;
  modes: FillMode[];
  onSelectMode: (mode: FillMode) => void;
}

/** 填充完成后贴在结果选区右下角的轻量切换按钮，支持原地重算而不增加撤销步数 */
const FillOptionsButton: React.FC<FillOptionsButtonProps> = ({
  position,
  mode,
  modes,
  onSelectMode,
}) => {
  const { t } = useDatabaseI18n();
  const [menuOpen, setMenuOpen] = useState(false);

  if (!position || modes.length <= 1) return null;

  return (
    <div
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className="absolute z-20"
      onMouseDown={event => event.stopPropagation()}
    >
      <Menu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        align="start"
        trigger={
          <button
            type="button"
            className={cn(
              "bg-surface border-line-1 text-ink-2 hover:text-ink-1 hover:border-accent shadow-card inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] border px-2 text-[11.5px] whitespace-nowrap transition-colors",
              menuOpen && "border-accent text-ink-1"
            )}
          >
            <ArrowDownToLine className="size-3" strokeWidth={1.75} />
            <span>{t("fill.options")}</span>
            <ChevronDown className="size-3" strokeWidth={1.75} />
          </button>
        }
      >
        <div className="text-ink-3 px-2.5 pt-1 pb-1 text-[11.5px]">{t("fill.optionsTitle")}</div>
        {modes.map(option => (
          <Menu.Item
            key={option}
            onSelect={() => {
              onSelectMode(option);
              setMenuOpen(false);
            }}
          >
            <span className="flex w-full items-center gap-2">
              <span>{t(`fill.mode.${option}`)}</span>
              {option === mode && <Check className="text-accent-text ml-auto size-3.5 shrink-0" />}
            </span>
          </Menu.Item>
        ))}
      </Menu>
    </div>
  );
};

export default FillOptionsButton;
