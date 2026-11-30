import { useAppI18n } from "@/app/i18n/react";
/**
 * 标题栏 —— 右列专属，不横贯全宽；样式 Tailwind 优先。
 */

import { useEffect } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Map as MapIcon,
  MessageCircle,
  Monitor,
  Moon,
  Search,
  Sun,
} from "lucide-react";
import { isWinOrLinux } from "@/platform";
import { usePage } from "@/page/PageProvider";
import { getPageMeta } from "@/page/core/pageMeta";
import { isEditableTarget } from "@tau/ui";
import { IconButton } from "@tau/ui";
import { nextAppearance, useThemeStore } from "@tau/themes/react";
import { useSearchStore } from "@/features/search/searchStore";
import { WindowControls } from "./WindowControls";
import { useShellStore } from "./shellStore";
import { useAssistOwned } from "./assistOwner";
import { useVisibleAssist } from "./useVisibleAssist";
import { SubagentAttention } from "@/features/chat/components/subagents/SubagentAttention";
import { PiTerminalAttention } from "@/features/chat/components/PiTerminalAttention";
import { useFeatureEnabled } from "./featureQueries";

export function Titlebar() {
  const { resolve, t } = useAppI18n();
  const { navigator, state, breadcrumbs } = usePage();
  const togglePalette = useSearchStore(s => s.togglePalette);

  // Alt+←/→ 全局键盘导航（Esc 在 PageProvider 内处理）；
  // 编辑上下文让位（macOS Option+←/→ 是按词移动光标）、输入法组合期间不抢键
  useEffect(() => {
    const onKeydown = (e: KeyboardEvent) => {
      if (!e.altKey || e.isComposing || isEditableTarget(e.target)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        const shell = useShellStore.getState();
        if (shell.assistExpanded) shell.setAssistExpanded(false);
        else navigator.back();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        navigator.forward();
      }
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [navigator]);

  const currentKey = state.back[state.back.length - 1]?.key;
  const assistOwned = useAssistOwned(currentKey);
  const chatEnabled = useFeatureEnabled("chat");
  // 对话已在眼前（对话页或辅助栏）时不再重复提示进行中的子任务
  const chatVisible = useShellStore(s => s.assistView === "chat") || currentKey === "chat";
  // 右栏视图铺满正文时，后退先收回右栏
  const expandedView = useVisibleAssist().expanded;
  const collapseExpanded = () => useShellStore.getState().setAssistExpanded(false);

  const crumb = currentKey ? resolve(getPageMeta(currentKey)?.label ?? currentKey) : "";
  /* 页面注册的自定义面包屑（usePageBreadcrumb）整条替换默认「label」；
     自定义内容可能可交互（如文章详情的速切器），须让出拖拽区 */
  const customCrumb = currentKey ? breadcrumbs.get(currentKey) : undefined;
  const canBack = state.back.length > 1 || expandedView;
  const canForward = state.forward.length > 0;

  return (
    <header className="app-region-drag flex items-center gap-2.5 px-3.5 select-none">
      <div className="app-region-no-drag flex items-center gap-2.5">
        <IconButton
          onClick={() => (expandedView ? collapseExpanded() : navigator.back())}
          disabled={!canBack}
          title={expandedView ? t("shell.collapseDock") : t("shell.backHint")}
          aria-label={t("shell.back")}
        >
          <ArrowLeft size={17} strokeWidth={1.75} />
        </IconButton>
        <IconButton
          onClick={() => navigator.forward()}
          disabled={!canForward}
          title={t("shell.forwardHint")}
          aria-label={t("shell.forward")}
        >
          <ArrowRight size={17} strokeWidth={1.75} />
        </IconButton>
      </div>
      {/* 自定义面包屑可能可交互（如详情页速切器），须让出拖拽区；null（加载中）回退默认 */}
      {customCrumb != null ? (
        <div className="app-region-no-drag flex min-w-0 items-center">{customCrumb}</div>
      ) : (
        <span className="text-tau-meta text-ink-2">{crumb}</span>
      )}

      <div className="flex-1" />
      {/* 全局搜索/命令面板（Ctrl+K） */}
      <button
        type="button"
        onClick={togglePalette}
        title={t("shell.searchHint")}
        className="app-region-no-drag bg-surface text-tau-sm text-ink-2 shadow-card hover:border-accent hover:text-ink-1 flex h-[30px] items-center gap-2 rounded-full border border-transparent pr-1 pl-3"
      >
        <Search size={13} strokeWidth={1.75} />
        {t("shell.search")}
        <kbd className="bg-hover text-tau-tiny text-ink-2 inline-flex h-5 items-center rounded-md px-1.5 font-mono">
          Ctrl K
        </kbd>
      </button>
      {/* 知识地图：全局视角的入口，在内容详情里点会以当前内容为中心打开 */}
      <KnowledgeMapToggle />
      {/* AI 对话停靠栏开关（对话页本身在栈顶、或页面自带对话栏时不显示） */}
      {currentKey !== "chat" && !assistOwned && chatEnabled && <AssistToggle />}
      {/* 主题切换：浅色 → 深色 → 跟随系统 循环（完整外观设置在 M5 设置中心） */}
      <ThemeToggle />
      {/* Windows/Linux 三键（Mac：自绘信号灯见 Sidebar 头部）；拖拽区行为见 header 类 */}
      <div className="app-region-no-drag">
        <SubagentAttention showRunning={!chatVisible} />
      </div>
      <div className="app-region-no-drag">
        <PiTerminalAttention />
      </div>
      <div className="app-region-no-drag">{isWinOrLinux && <WindowControls />}</div>
    </header>
  );
}

/** 详情页 → 地图节点键；其余页面不带 focus */
export function focusKeyOf(entry: { key: string; params: Record<string, unknown> } | undefined) {
  if (!entry) return undefined;
  const id = Number(entry.key === "project-detail" ? entry.params.itemId : entry.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  if (entry.key === "card-detail") return `card:${id}`;
  if (entry.key === "article-detail") return `article:${id}`;
  if (entry.key === "project-detail") return `project-item:${id}`;
  return undefined;
}

/** 知识地图入口：在地图页时选中态，再点回到原处 */
function KnowledgeMapToggle() {
  const { t } = useAppI18n();
  const { navigator, state } = usePage();
  const top = state.back[state.back.length - 1];
  const active = top?.key === "knowledge-map";
  return (
    <div className="app-region-no-drag">
      <IconButton
        onClick={() => {
          if (active) {
            navigator.back();
            return;
          }
          const focus = focusKeyOf(top);
          navigator.push("knowledge-map", focus ? { focus } : {});
        }}
        title={active ? t("shell.return") : t("shell.map")}
        aria-label={t("shell.map")}
        aria-pressed={active}
        className={active ? "bg-selected text-accent-text hover:bg-selected" : undefined}
      >
        <MapIcon size={17} strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}

/** AI 对话停靠栏开关：打开时 accent 轻染（同侧栏选中语言） */
function AssistToggle() {
  const { t } = useAppI18n();
  const open = useShellStore(s => s.assistView === "chat");
  const toggle = useShellStore(s => s.toggleAssist);
  return (
    <div className="app-region-no-drag">
      <IconButton
        onClick={toggle}
        title={open ? t("shell.collapseChat") : t("shell.chatHint")}
        aria-label={t("nav.chat")}
        aria-pressed={open}
        className={open ? "bg-selected text-accent-text hover:bg-selected" : undefined}
      >
        <MessageCircle size={17} strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}

const APPEARANCE_LABELS = {
  light: "shell.light",
  dark: "shell.dark",
  system: "shell.system",
} as const;

/** 快捷明暗切换：icon 反映当前偏好，点击按 浅色 → 深色 → 跟随系统 循环（不动主题族）。 */
export function ThemeToggle() {
  const { t } = useAppI18n();
  const appearance = useThemeStore(s => s.appearance);
  const mode = useThemeStore(s => s.mode);
  const setAppearance = useThemeStore(s => s.setAppearance);

  const label = t(APPEARANCE_LABELS[appearance]);
  const Icon = appearance === "system" ? Monitor : mode === "dark" ? Moon : Sun;

  return (
    <div className="app-region-no-drag">
      <IconButton
        onClick={() => setAppearance(nextAppearance(appearance))}
        title={t("shell.modeHint", { mode: label })}
        aria-label={t("shell.modeLabel", { mode: label })}
      >
        <Icon size={17} strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}
