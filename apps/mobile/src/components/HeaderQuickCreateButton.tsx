// 顶栏新建按钮：仅在「满血版（MOBILE_AI_ENABLED）+ 手机紧凑档」显示，承接原底栏中央 ＋ 的新建菜单与长按语音速记。
// iOS 非满血版由底栏中央 ＋ 承担，中等/宽档由左导航条顶部 ＋ 承担，这两种形态下本组件不渲染。

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Mic, Plus } from "lucide-react";
import { MOBILE_AI_ENABLED } from "../config/aiFeature";
import { useRouterContext } from "../router";
import { useWindowClass } from "../router/windowClass";
import { useMobileI18n } from "../services/i18n-react";
import { QuickCreateMenu } from "./QuickCreateMenu";
import { useQuickCreate, type QuickCreateKey } from "./useQuickCreate";

export function HeaderQuickCreateButton() {
  const windowClass = useWindowClass();
  if (!MOBILE_AI_ENABLED || windowClass !== "compact") return null;
  return <HeaderQuickCreateTrigger />;
}

function HeaderQuickCreateTrigger() {
  const { t } = useMobileI18n();
  const { state, navigator } = useRouterContext();
  const [menuOpen, setMenuOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number }>({ top: 72, right: 18 });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const entries = state.screens.entries;
  const topEntryId = entries[entries.length - 1]?.id;

  // 页面栈切换（如点击底部 Dock 切 Tab）时收起菜单
  useEffect(() => {
    setMenuOpen(false);
  }, [topEntryId]);

  useEffect(() => {
    if (!menuOpen || !topEntryId) return;
    return navigator.registerBackHandler(
      topEntryId,
      () => {
        setMenuOpen(false);
        return true;
      },
      { blockEdgeBack: true }
    );
  }, [menuOpen, topEntryId, navigator]);

  const updateAnchor = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchor({
      top: Math.round(rect.bottom + 10),
      right: Math.max(12, Math.round(window.innerWidth - rect.right)),
    });
  }, []);

  const quickCreate = useQuickCreate({
    onTap: () => {
      updateAnchor();
      setMenuOpen(open => !open);
    },
    onHoldStart: () => {
      updateAnchor();
      setMenuOpen(false);
    },
    capturePosition: { top: `${anchor.top}px` },
  });
  const { holding } = quickCreate;

  useEffect(() => {
    if (!menuOpen && !holding) return;
    window.addEventListener("resize", updateAnchor);
    return () => window.removeEventListener("resize", updateAnchor);
  }, [menuOpen, holding, updateAnchor]);

  const onSelect = (key: QuickCreateKey) => {
    setMenuOpen(false);
    quickCreate.run(key);
  };

  return (
    <>
      <button
        ref={buttonRef}
        data-no-tab-swipe
        type="button"
        aria-label={t("nav.create")}
        aria-expanded={menuOpen}
        className={`grid h-[42px] w-[42px] place-items-center rounded-[15px] transition-transform duration-200 select-none active:scale-88 ${
          holding
            ? "bg-accent text-ink-inverse"
            : menuOpen
              ? "bg-accent-soft text-accent-text"
              : "bg-surface text-ink-2 shadow-card"
        }`}
        style={{
          ...quickCreate.fabBind.style,
          boxShadow: holding
            ? "0 0 0 8px var(--tau-accent-soft), var(--tau-shadow-lift)"
            : undefined,
          transform: holding ? "scale(1.08)" : menuOpen ? "rotate(45deg)" : undefined,
        }}
        onPointerDown={quickCreate.fabBind.onPointerDown}
        onMouseDown={quickCreate.fabBind.onMouseDown}
        onContextMenu={quickCreate.fabBind.onContextMenu}
      >
        {holding ? (
          <Mic size={20} strokeWidth={2.3} aria-hidden="true" />
        ) : (
          <Plus size={21} strokeWidth={2.1} aria-hidden="true" />
        )}
      </button>

      {menuOpen
        ? createPortal(
            <>
              <button
                type="button"
                aria-label={t("nav.closeCreate")}
                onClick={() => setMenuOpen(false)}
                className="fixed inset-0"
                style={{ zIndex: 46, background: "var(--tau-overlay)" }}
                data-no-tab-swipe
              />
              <QuickCreateMenu
                onSelect={onSelect}
                className="fixed overflow-y-auto"
                style={{
                  zIndex: 47,
                  top: anchor.top,
                  right: anchor.right,
                  maxHeight: `calc(100dvh - ${anchor.top}px - var(--mobile-safe-bottom) - 12px)`,
                  transformOrigin: "top right",
                }}
              />
            </>,
            document.body
          )
        : null}

      {quickCreate.captureCard}
    </>
  );
}
