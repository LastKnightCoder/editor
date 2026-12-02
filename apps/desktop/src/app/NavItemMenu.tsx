/**
 * 侧栏条目与分组头的右键菜单：
 * - 可开关内置条目：打开、从侧栏隐藏（可撤销）、管理侧栏功能…、已自定义排序时提供恢复默认顺序；
 * - 不可隐藏条目（今日、插件）：仅在已自定义排序时包右键菜单提供恢复默认顺序；
 * - 分组头：折叠/展开、已自定义排序时提供恢复默认顺序。
 */

import type { ReactNode } from "react";
import { ContextMenu, Menu, toast } from "@tau/ui";
import { ALWAYS_ON_FEATURES, featureParent } from "./features";
import { useFeatures } from "./featureQueries";
import { useShellStore } from "./shellStore";
import { NAV_SECTIONS, type NavItem } from "./navigation";
import { useSettingsStore } from "./settingsStore";
import { useAppI18n } from "./i18n/react";

function dependentsOf(key: string): string[] {
  return NAV_SECTIONS.flatMap(section =>
    section.items.filter(item => featureParent(item.key) === key).map(item => item.label)
  );
}

export function NavItemMenu({
  item,
  onOpen,
  children,
}: {
  item: NavItem;
  onOpen: () => void;
  children: ReactNode;
}) {
  const { disabled, setDisabled } = useFeatures();
  const order = useShellStore(s => s.sidebarOrder);
  const setOrder = useShellStore(s => s.setSidebarOrder);
  const openSettings = useSettingsStore(s => s.openSettings);
  const { locale, t } = useAppI18n();
  const hideable = !item.plugin && !ALWAYS_ON_FEATURES.has(item.key);
  const hasCustomOrder = order !== null;

  if (!hideable && !hasCustomOrder) return <>{children}</>;

  const dependents = hideable ? dependentsOf(item.key) : [];
  const dependentsText = dependents.join(locale === "en-US" ? ", " : "、");
  const hide = () => {
    const before = [...disabled];
    void setDisabled([...before, item.key]).then(ok => {
      if (!ok) return;
      toast.info(t("nav.itemHideToast", { name: item.label }), {
        duration: 5000,
        action: { label: t("nav.itemUndo"), onClick: () => void setDisabled(before) },
      });
    });
  };

  return (
    <ContextMenu
      content={
        <>
          <Menu.Item onSelect={onOpen}>{t("nav.itemOpen")}</Menu.Item>
          {hideable && (
            <>
              <Menu.Separator />
              <Menu.Item onSelect={hide}>
                {dependents.length
                  ? t("nav.itemHideWith", { name: item.label, dependents: dependentsText })
                  : t("nav.itemHide", { name: item.label })}
              </Menu.Item>
              <Menu.Item onSelect={() => openSettings("features")}>
                {t("nav.itemManageFeatures")}
              </Menu.Item>
            </>
          )}
          {hasCustomOrder && (
            <>
              <Menu.Separator />
              <Menu.Item onSelect={() => setOrder(null)}>{t("nav.resetOrder")}</Menu.Item>
            </>
          )}
        </>
      }
    >
      {children}
    </ContextMenu>
  );
}

export function NavSectionMenu({
  label,
  folded,
  onToggle,
  children,
}: {
  label: string;
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const order = useShellStore(s => s.sidebarOrder);
  const setOrder = useShellStore(s => s.setSidebarOrder);
  const { t } = useAppI18n();

  return (
    <ContextMenu
      content={
        <>
          <Menu.Item onSelect={onToggle}>
            {t(folded ? "shell.expandGroup" : "shell.collapseGroup", { name: label })}
          </Menu.Item>
          {order !== null && (
            <>
              <Menu.Separator />
              <Menu.Item onSelect={() => setOrder(null)}>{t("nav.resetOrder")}</Menu.Item>
            </>
          )}
        </>
      }
    >
      {children}
    </ContextMenu>
  );
}
