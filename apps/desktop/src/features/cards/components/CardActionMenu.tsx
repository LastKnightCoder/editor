/**
 * 卡片条目操作菜单（⋯）：卡面 CardItemView 与预览 CardPreviewDialog 共用的
 * 单一实现，替代两处重复维护的等价菜单。菜单项 = 窗口打开（Electron）/ 置顶 /
 * 进入详情（可选）/ 演示模式 / 导出×4 / 删除；两处消费的差异经
 * props 表达——预览在菜单内提供「进入详情」且演示前需落盘并收起弹窗。
 */

import { useCardsI18n } from "../i18n";
import type { LucideIcon } from "lucide-react";
import {
  BookOpen,
  Download,
  ExternalLink,
  FileType,
  FileText,
  Image as ImageIcon,
  ListChecks,
  Maximize2,
  Pin,
  Play,
  Trash2,
} from "lucide-react";
import type { ReactElement } from "react";
import type { ICard } from "@/types";
import { Menu } from "@tau/ui";
import { useListI18n } from "@/features/shared/list/i18n";
import type { CardItemActions } from "../types";
import { PluginActionMenuItems } from "@/app/plugins/action-menu";

function MenuIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-[15px] shrink-0" strokeWidth={1.75} />;
}

export interface CardActionMenuProps {
  card: ICard;
  actions: CardItemActions;
  /** 菜单触发器（两处消费的图标按钮尺寸不同，由调用方给定） */
  trigger: ReactElement;
  /** 「进入详情」菜单项（渲染在置顶之后）：预览在菜单内提供，卡面走独立图标按钮不传 */
  detailItem?: { onSelect(): void };
  /** 演示前置动作：预览需先落盘正文并收起弹窗；未传则直呼 onPresent */
  onBeforePresent?: () => Promise<void> | void;
}

export function CardActionMenu({
  card,
  actions,
  trigger,
  detailItem,
  onBeforePresent,
}: CardActionMenuProps) {
  const { t } = useCardsI18n();
  const { t: tList } = useListI18n();
  return (
    <Menu align="end" trigger={trigger}>
      {actions.onOpenWindow && (
        <Menu.Item
          onSelect={() => actions.onOpenWindow?.(card)}
          icon={<MenuIcon icon={ExternalLink} />}
        >
          {t("action.window")}
        </Menu.Item>
      )}
      <Menu.Item onSelect={() => actions.onToggleTop(card)} icon={<MenuIcon icon={Pin} />}>
        {t(card.isTop ? "action.unpin" : "action.pin")}
      </Menu.Item>
      {detailItem && (
        <Menu.Item onSelect={detailItem.onSelect} icon={<MenuIcon icon={Maximize2} />}>
          {t("action.detail")}
        </Menu.Item>
      )}
      <Menu.Item
        onSelect={() => {
          void (async () => {
            await onBeforePresent?.();
            actions.onPresent(card);
          })().catch(() => {});
        }}
        icon={<MenuIcon icon={Play} />}
      >
        {t("action.present")}
      </Menu.Item>
      <Menu.Submenu label={t("action.export")} icon={<MenuIcon icon={Download} />}>
        <Menu.Item
          onSelect={() => actions.onExportMarkdown(card)}
          icon={<MenuIcon icon={FileText} />}
        >
          Markdown
        </Menu.Item>
        <Menu.Item onSelect={() => actions.onExportWord(card)} icon={<MenuIcon icon={FileText} />}>
          {t("export.word")}
        </Menu.Item>
        <Menu.Item
          onSelect={() => actions.onExportImage(card)}
          icon={<MenuIcon icon={ImageIcon} />}
        >
          {t("export.image")}
        </Menu.Item>
        <Menu.Item onSelect={() => actions.onExportEpub(card)} icon={<MenuIcon icon={BookOpen} />}>
          EPUB
        </Menu.Item>
        <Menu.Item onSelect={() => actions.onExportPdf(card)} icon={<MenuIcon icon={FileType} />}>
          PDF
        </Menu.Item>
      </Menu.Submenu>
      <PluginActionMenuItems target={{ kind: "card", id: String(card.id) }} />
      {actions.onSelect && (
        <Menu.Item onSelect={() => actions.onSelect?.(card)} icon={<MenuIcon icon={ListChecks} />}>
          {tList("batch.multiSelect")}
        </Menu.Item>
      )}
      <Menu.Separator />
      <Menu.Item danger onSelect={() => actions.onDelete(card)} icon={<MenuIcon icon={Trash2} />}>
        {t("action.delete")}
      </Menu.Item>
    </Menu>
  );
}
