import { useMobileI18n } from "../services/i18n-react";
// 全局底部 Dock（v2 模板）：4 个 Tab 根（今天/卡片/日记/我的）+ 中央主按钮。
// 满血版（MOBILE_AI_ENABLED）中央为 AI 入口，轻点直接进入新对话；
// iOS 非满血版中央保持原 ＋ 新建按钮（轻点展开新建菜单、长按直接语音速记）。
// 由 AppShell 在 RouterProvider 内挂载：只在 4 个 Tab 根显示，
// 编辑器/详情/任务中心/番茄专注等二级页自动隐藏；Tab 切换 = popTo 已有实例或 push 新页。

import { useEffect, useState, type ReactNode } from "react";
import { Mic, Plus, Sparkles } from "lucide-react";
import { MOBILE_AI_ENABLED } from "../config/aiFeature";
import { useRouterContext, switchTabScreen, resolveTabNeighbor, isTabRoot } from "../router";
import { useKeyboardViewport } from "./KeyboardViewportProvider";
import { warmupDiaryTabCache } from "../features/diary/store/useDiaryStore";
import { QuickCreateMenu } from "./QuickCreateMenu";
import { useQuickCreate, type QuickCreateKey } from "./useQuickCreate";
import { NAV_TABS, useActiveTab, type NavTab } from "./navTabs";
import { useFeedbackUnread } from "../features/settings/feedback/inboxStore";
import { useActiveChatActivity } from "./useActiveChatActivity";

// 预热延迟：避开当前 tab 首屏渲染再拉邻居数据
const WARMUP_DELAY_MS = 600;

function AppDock() {
  const { state } = useRouterContext();

  const entries = state.screens.entries;
  const topKey = entries[entries.length - 1]?.key ?? "home";
  // Dock 只在 Tab 根显示：二级页（任务中心/番茄专注等）与沉浸 overlay 一律隐藏
  const { isKeyboardVisible } = useKeyboardViewport();
  // 键盘弹出时让出底部：Dock 固定在屏幕底，键盘上方的可见区不再需要它
  const visible = isTabRoot(topKey) && !isKeyboardVisible;
  const activeTab = useActiveTab();
  const feedbackUnread = useFeedbackUnread();

  // 邻居 tab 数据预热：延迟一拍避开当前 tab 首屏渲染，滑切拖出预览层时数据已在缓存。
  // 预热什么由各域自查（日记域外：卡片 tab 与首页共享全局查询、我的 tab 无首屏请求）
  useEffect(() => {
    if (!visible) return;
    const neighbors = [resolveTabNeighbor(activeTab, -1), resolveTabNeighbor(activeTab, 1)];
    if (!neighbors.includes("diaryHome")) return;
    const timer = window.setTimeout(() => warmupDiaryTabCache(), WARMUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [visible, activeTab]);

  if (!visible) return null;

  return MOBILE_AI_ENABLED ? (
    <DockNavigation activeTab={activeTab} feedbackUnread={feedbackUnread}>
      <DockAiButton />
    </DockNavigation>
  ) : (
    <DockCreateNavigation activeTab={activeTab} feedbackUnread={feedbackUnread} />
  );
}

type DockNavigationProps = {
  activeTab: string;
  feedbackUnread: number;
  children: ReactNode;
  onSwitchTab?(): void;
};

function DockNavigation({ activeTab, feedbackUnread, children, onSwitchTab }: DockNavigationProps) {
  const { t } = useMobileI18n();
  const { navigator } = useRouterContext();
  const switchTab = (key: string) => {
    onSwitchTab?.();
    switchTabScreen(navigator, key);
  };

  return (
    <nav
      aria-label={t("nav.main")}
      data-no-tab-swipe
      className="fixed inset-x-0 bottom-0"
      style={{
        zIndex: 45,
        paddingTop: "var(--dock-gap)",
        paddingBottom: "var(--dock-bottom-inset)",
        pointerEvents: "none",
        background: "var(--dock-bg)",
        // 不用 borderTop / 内层高光：深色下会呈现两条可见边线
      }}
    >
      <div className="pointer-events-auto relative mx-3 flex h-[62px] items-center rounded-[22px] px-2">
        {NAV_TABS.slice(0, 2).map(tab => (
          <DockTab
            key={tab.key}
            tab={tab}
            active={activeTab === tab.key}
            dot={tab.key === "settings" && feedbackUnread > 0}
            onClick={() => switchTab(tab.key)}
          />
        ))}

        {children}

        {NAV_TABS.slice(2).map(tab => (
          <DockTab
            key={tab.key}
            tab={tab}
            active={activeTab === tab.key}
            dot={tab.key === "settings" && feedbackUnread > 0}
            onClick={() => switchTab(tab.key)}
          />
        ))}
      </div>
    </nav>
  );
}

/** 满血版底栏中央 AI 按钮：轻点直接推入新对话，后台运行或待审批时右上角亮状态点 */
function DockAiButton() {
  const { t } = useMobileI18n();
  const { navigator } = useRouterContext();
  const activity = useActiveChatActivity();
  const urgent = activity?.kind === "approval" || activity?.kind === "question";

  return (
    <div className="grid w-[74px] shrink-0 justify-center">
      <button
        type="button"
        aria-label={t("nav.aiNew")}
        onClick={() =>
          navigator.push("aiChat", {
            sessionId: crypto.randomUUID(),
            isNew: "1",
          })
        }
        className="text-ink-inverse relative z-10 grid h-[54px] w-[54px] place-items-center rounded-[19px] transition-transform duration-200 select-none active:scale-92"
        style={{
          background: "var(--tau-accent)",
          boxShadow: "var(--tau-shadow-lift)",
        }}
      >
        <Sparkles size={24} strokeWidth={2.2} aria-hidden="true" />
        {activity && (
          <span
            aria-hidden="true"
            className={`absolute rounded-full ${
              urgent
                ? "bg-danger top-1.5 right-1.5 size-[9px]"
                : "bg-ink-inverse pulse-soft top-2 right-2 size-[7px]"
            }`}
            style={urgent ? { boxShadow: "0 0 0 2px var(--tau-accent)" } : undefined}
          />
        )}
      </button>
    </div>
  );
}

/** iOS 非满血版底栏中央 ＋：保持原轻点新建菜单与长按语音速记 */
function DockCreateNavigation(props: Pick<DockNavigationProps, "activeTab" | "feedbackUnread">) {
  const { t } = useMobileI18n();
  const { state, navigator } = useRouterContext();
  const [menuOpen, setMenuOpen] = useState(false);
  const topEntryId = state.screens.entries[state.screens.entries.length - 1]?.id;
  useEffect(() => setMenuOpen(false), [topEntryId]);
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

  const quickCreate = useQuickCreate({
    onTap: () => setMenuOpen(open => !open),
    onHoldStart: () => setMenuOpen(false),
    capturePosition: { bottom: "calc(var(--dock-visual-height) + 14px)" },
  });
  const { holding } = quickCreate;

  const onFabAction = (key: QuickCreateKey) => {
    setMenuOpen(false);
    quickCreate.run(key);
  };

  return (
    <>
      {menuOpen ? (
        <button
          type="button"
          aria-label={t("nav.closeCreate")}
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0"
          style={{ zIndex: 44, background: "var(--tau-overlay)" }}
          data-no-tab-swipe
        />
      ) : null}
      <DockNavigation {...props} onSwitchTab={() => setMenuOpen(false)}>
        {/* 菜单底边离 Dock 舰体上沿 12px，不压任何导航 */}
        <QuickCreateMenu
          onSelect={onFabAction}
          className="absolute bottom-[calc(100%+12px)] left-1/2"
          style={{
            zIndex: 1,
            opacity: menuOpen ? 1 : 0,
            transform: menuOpen
              ? "translateX(-50%)"
              : "translateX(-50%) translateY(12px) scale(0.96)",
            transformOrigin: "bottom center",
            pointerEvents: menuOpen ? "auto" : "none",
            visibility: menuOpen ? "visible" : "hidden",
            transition: menuOpen
              ? "transform 0.24s var(--ease-bounce), opacity 0.18s ease"
              : "transform 0.16s ease, opacity 0.12s ease, visibility 0s 0.16s",
          }}
        />
        <div className="grid w-[74px] shrink-0 justify-center">
          <button
            type="button"
            aria-label={t("nav.create")}
            aria-expanded={menuOpen}
            className="text-ink-inverse z-10 grid h-[54px] w-[54px] place-items-center rounded-[19px] transition-transform duration-200 select-none"
            style={{
              ...quickCreate.fabBind.style,
              background: "var(--tau-accent)",
              boxShadow: holding
                ? "0 0 0 10px var(--tau-accent-soft), var(--tau-shadow-lift)"
                : "var(--tau-shadow-lift)",
              transform: holding ? "scale(1.12)" : menuOpen ? "rotate(45deg)" : undefined,
            }}
            onPointerDown={quickCreate.fabBind.onPointerDown}
            onMouseDown={quickCreate.fabBind.onMouseDown}
            onContextMenu={quickCreate.fabBind.onContextMenu}
          >
            {holding ? (
              <Mic size={26} strokeWidth={2.4} aria-hidden="true" />
            ) : (
              <Plus size={24} strokeWidth={2.6} aria-hidden="true" />
            )}
          </button>
        </div>
      </DockNavigation>
      {quickCreate.captureCard}
    </>
  );
}

function DockTab({
  tab,
  active,
  dot,
  onClick,
}: {
  tab: NavTab;
  active: boolean;
  /** 右上角红点（「我的」有未读的反馈回复时） */
  dot: boolean;
  onClick: () => void;
}) {
  const Icon = tab.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={tab.label}
      aria-current={active ? "page" : undefined}
      className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-[3px] transition-colors duration-200"
      style={{ color: active ? "var(--tau-accent)" : "var(--tau-ink-3)" }}
    >
      {/* 选中态靠颜色与描边粗细区分，不加背景 */}
      <span className="relative grid h-[26px] place-items-center">
        {/* 描边粗细走 CSS 属性而非 SVG attribute，才能和颜色一起过渡 */}
        <Icon
          size={20}
          aria-hidden="true"
          style={{ strokeWidth: active ? 2.3 : 1.9, transition: "stroke-width 0.2s ease" }}
        />
        {dot && (
          <span
            aria-hidden="true"
            className="bg-accent absolute top-[-1px] right-[-5px] size-[7px] rounded-full"
          />
        )}
      </span>
      <span className="text-[10px] font-semibold">{tab.label}</span>
    </button>
  );
}

export { AppDock };
