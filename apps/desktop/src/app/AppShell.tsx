/**
 * AppShell —— 融合骨架，样式 Tailwind 优先。
 *
 *   ┌──────────┬──────────────────────────┐
 *   │ sidebar-head │ titlebar（右列专属）    │ ← 46px 对齐
 *   │ 导航图标      │ content（page 栈）| 辅助栏 │
 *   │ （整高贯通）  │ statusbar（右列专属）   │
 *   └──────────┴──────────────────────────┘
 *
 * 挂载：主窗口 / 默认重定向 /shell（router.tsx）。
 */

import { resetActivePageChatContexts } from "@/services/active-page-chat-context";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import clsx from "clsx";
import { PageProvider, usePage } from "@/page/PageProvider";
import { PageHost } from "@/page/PageHost";
import { PageNavigationBridge } from "./PageNavigationBridge";
import { DesktopPluginProvider } from "./plugins/PluginProvider";
import { Loading, NotificationHost, ToastHost, cn, initScrollbarAutoHide } from "@tau/ui";
import { SearchPalette } from "@/features/search/SearchPalette";
import { SettingsScreen } from "@/features/settings/SettingsScreen";
import { ShortcutsOverlay } from "@/features/shortcuts/ShortcutsOverlay";
import { MarkdownExportHost } from "@/features/transfer/MarkdownExportHost";
import { ImportWizardHost } from "@/features/transfer/ImportWizardHost";
import { PluginPermissionPrompt } from "@/features/plugins/permissions/PluginPermissionPrompt";
import { BrowserCompanionHost } from "@/features/browser-companion/BrowserCompanionHost";
import { PiTerminalHost } from "@/features/chat/components/PiTerminalHost";
import { PluginEntityPickerHost } from "@/features/plugins/permissions/PluginEntityPickerHost";
import { PluginContentActionHost } from "@/features/plugins/permissions/PluginContentActionHost";
import { FlashcardCreationHost } from "@/features/flashcards/FlashcardCreationHost";
import { useSearchStore } from "@/features/search/searchStore";
import { isReplayableVisit } from "@/features/search/searchMeta";
import useSettingStore from "@/stores/useSettingStore";
import { useThemeRuntime } from "./useThemeRuntime";
import { Sidebar } from "./Sidebar";
import { Titlebar } from "./Titlebar";
import { ChatShortcuts } from "./ChatShortcuts";
import { AssistDock } from "./AssistDock";
import { clearWebDock, useExternalWebLinkClick } from "@/features/web/openInDock";
import { useVisibleAssist } from "./useVisibleAssist";
import { AuroraBackdrop } from "./AuroraBackdrop";
import {
  useShellStore,
  SIDEBAR_COLLAPSED_W,
  SIDEBAR_COLLAPSE_W,
  SIDEBAR_EXPAND_W,
} from "./shellStore";
import { ensureDatabaseReady } from "./databaseReady";
import { recordPerfStage } from "@/utils/perf-observer";
import { useNotificationBridge } from "@/features/notifications/useNotificationBridge";
import { AiTaskNotificationHost } from "@/features/notifications/AiTaskNotificationHost";
import { TranscriptionFailureDialog } from "@/features/notifications/TranscriptionFailureDialog";
import { useReminderOpen } from "./useReminderOpen";
import JoinRequestNotifications from "@/components/JoinRequestNotifications";
import AutoUpdateChecker from "@/components/AutoUpdateChecker";
import "./base.css";
import "../pages";
import { useFeatureEnabled, useWorkspacePreferences } from "./featureQueries";
import { FeatureOnboarding } from "./FeatureOnboarding";
import { useAppI18n } from "./i18n/react";
import { parseUpgradeRequiredError } from "@tau/shared/upgrade-prompt";
import { UpgradePromptCard } from "@/features/upgrade-prompt/UpgradePromptContent";
import { LibraryGate } from "@/features/library-storage/LibraryGate";
import { LibraryUnavailable } from "@/features/library-storage/LibraryUnavailable";

/** 启动态叶子：只订阅语言刷新启动文案，不连带壳层主树重渲染。 */
function BootState({
  boot,
  bootError,
  onRetry,
  onEnterAnyway,
  enterAnywayDisabled,
}: {
  boot: "connecting" | "failed";
  bootError: string;
  onRetry: () => void;
  onEnterAnyway: () => void;
  enterAnywayDisabled: boolean;
}) {
  const { t } = useAppI18n();
  const upgradeMatch = boot === "failed" ? parseUpgradeRequiredError(bootError) : null;
  return (
    <div className={shellRootClass}>
      {boot === "connecting" ? (
        <div className="col-span-full flex min-w-0 flex-col items-center justify-center p-6">
          <Loading label={t("shell.dbConnecting")} minHeight={0} className="h-auto" />
        </div>
      ) : upgradeMatch ? (
        <div className="col-span-full flex min-w-0 flex-col items-center justify-center p-6">
          <UpgradePromptCard
            request={{
              reason: upgradeMatch.reason,
              minAppVersion: upgradeMatch.minAppVersion,
              rawError: upgradeMatch.rawMessage,
              critical: true,
            }}
            onRetry={onRetry}
          />
        </div>
      ) : (
        <div className="col-span-full min-w-0">
          <LibraryUnavailable
            onRetry={onRetry}
            onEnterAnyway={onEnterAnyway}
            enterAnywayDisabled={enterAnywayDisabled}
          >
            <div className="text-ink-1 p-6">
              <p className="text-danger mb-3">{t("shell.dbFailed")}</p>
              {bootError && (
                <p className="text-ink-2 text-tau-caption mb-3 max-w-2xl break-words">
                  {bootError}
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onRetry}
                  className="rounded-tau-md bg-accent text-ink-inverse px-4 py-1.5"
                >
                  {t("shell.retry")}
                </button>
                <button
                  type="button"
                  onClick={onEnterAnyway}
                  disabled={enterAnywayDisabled}
                  className="rounded-tau-md bg-hover text-ink-2 px-4 py-1.5"
                >
                  {t("shell.enterAnyway")}
                </button>
              </div>
            </div>
          </LibraryUnavailable>
        </div>
      )}
    </div>
  );
}

// 壳层根：三列骨架（侧栏 / 拖宽热区 / 右列）；排版基准 text-tau-body = 13px/1.65。
// 行必须显式 100vh：grid 隐式 auto 行会让右列随内容撑高，滚动链整条失效。
// isolate：极光背景层用 -z-10 垫在内容之下、根底色之上，需要根自成层叠上下文。
// app 类 = base.css 的 .app 作用域锚点（button cursor / focus-ring / 滚动条等 reset）
const shellRootClass =
  "app relative isolate grid h-screen min-w-0 grid-cols-[auto_4px_minmax(0,1fr)] grid-rows-[100vh] " +
  "overflow-hidden bg-page font-tau text-tau-body text-ink-1 antialiased";

// 开发悬浮球：只在开发构建里加载（import.meta.env.DEV 为常量，生产包里整段被摇掉）
const DevFloatingBall = import.meta.env.DEV
  ? lazy(() => import("@/devtools").then(m => ({ default: m.DevFloatingBall })))
  : null;

export default function AppShell() {
  useThemeRuntime();
  const databaseName = useSettingStore(state => state.setting.database.active);
  useEffect(
    () =>
      useSettingStore.subscribe((next, previous) => {
        if (next.setting.database.active !== previous.setting.database.active) {
          useShellStore.getState().releasePluginDock();
          clearWebDock();
          resetActivePageChatContexts();
        }
      }),
    []
  );
  // key = 活动数据库名：切库时整体重建壳层（含启动连接流程与页面栈）
  return (
    <LibraryGate>
      <ShellBody key={databaseName} />
    </LibraryGate>
  );
}

function ShellBody() {
  const settingInited = useSettingStore(state => state.inited);
  const [boot, setBoot] = useState<"connecting" | "failed" | "ready">("connecting");
  const [bootError, setBootError] = useState("");
  const startedAt = useRef(performance.now());

  const connect = useCallback(() => {
    setBoot("connecting");
    setBootError("");
    ensureDatabaseReady(setBootError).then(ok => {
      recordPerfStage(ok ? "startup:database-ready" : "startup:database-failed", startedAt.current);
      setBoot(ok ? "ready" : "failed");
    });
  }, []);

  useEffect(() => {
    if (settingInited) {
      recordPerfStage("startup:settings-ready", startedAt.current);
      connect();
    }
  }, [connect, settingInited]);

  useEffect(() => initScrollbarAutoHide(), []);

  /* 页面缩放（Ctrl±/Ctrl+滚轮）压缩 CSS 视口，壳层 min-w 会超出视口被裁：zoom
     变化时上报主进程按 zoomFactor 放大窗口最小尺寸。zoom 变化必伴生 window
     resize（视口 CSS 尺寸改变），resize 即统一信号源，覆盖全部缩放路径 */
  useEffect(() => {
    let lastZoom = 0;
    const reportZoom = () => {
      const zoom = window.electron?.getZoomFactor?.() ?? 1;
      if (zoom === lastZoom) return;
      lastZoom = zoom;
      void window.electron?.invoke("refresh-window-min-size");
    };
    reportZoom();
    window.addEventListener("resize", reportZoom);
    return () => window.removeEventListener("resize", reportZoom);
  }, []);

  if (boot !== "ready") {
    return (
      <BootState
        boot={boot}
        bootError={bootError}
        onRetry={connect}
        onEnterAnyway={() => setBoot("ready")}
        enterAnywayDisabled={/KNOWLEDGE_MIGRATION|DB_MODEL_INCOMPATIBLE|DB_SCHEMA_/.test(bootError)}
      />
    );
  }

  return <ShellReady startedAt={startedAt.current} />;
}

/** 新建的工作区先选用途，再进入主界面；偏好读不到时直接进入 */
function ShellReady({ startedAt }: { startedAt: number }) {
  const preferences = useWorkspacePreferences();
  if (preferences.isPending) {
    return (
      <div className={shellRootClass}>
        <div className="col-span-full" />
      </div>
    );
  }
  if (preferences.data?.onboarding === "pending") {
    return (
      <div className={cn(shellRootClass, "grid-cols-1")}>
        <FeatureOnboarding />
        <ToastHost />
      </div>
    );
  }
  return (
    <PageProvider initialKey="home">
      <PageNavigationBridge />
      <DesktopPluginProvider>
        <ShellLayout startedAt={startedAt} />
      </DesktopPluginProvider>
    </PageProvider>
  );
}

function ShellLayout({ startedAt }: { startedAt: number }) {
  useExternalWebLinkClick();
  useEffect(() => recordPerfStage("startup:shell-ready", startedAt), [startedAt]);
  const { state } = usePage();
  const chatEnabled = useFeatureEnabled("chat");
  const assistExpanded = useVisibleAssist().expanded;
  const width = useShellStore(s => s.sidebarWidth);
  const setWidth = useShellStore(s => s.setSidebarWidth);
  const toggle = useShellStore(s => s.toggleSidebar);
  // 拖拽中需即时跟随鼠标：Sidebar 据此关掉宽度过渡动画（否则 220ms 缓动成橡皮筋）
  const [sidebarResizing, setSidebarResizing] = useState(false);

  // 页面访问记录 → 搜索面板空态的「最近访问 + 常用」（连续停留同页只记一次）
  const recordVisit = useSearchStore(s => s.recordVisit);
  const currentKey = state.back[state.back.length - 1]?.key;
  const lastRecorded = useRef<string | null>(null);
  useEffect(() => {
    if (!currentKey || lastRecorded.current === currentKey) return;
    lastRecorded.current = currentKey;
    if (!isReplayableVisit(currentKey)) return; // 二级页只存 key 无法回跳（缺 id）
    recordVisit(currentKey);
  }, [currentKey, recordVisit]);

  // 跨窗口通知桥：系统窗口转发的按钮执行 + 主进程直投卡与卡栈生命周期的回报
  const onNotificationItemsChange = useNotificationBridge();
  useReminderOpen();

  return (
    <div className={shellRootClass} style={{ ["--tau-sidebar-w" as string]: `${width}px` }}>
      <AuroraBackdrop />
      <Sidebar resizing={sidebarResizing} />
      <SidebarResizer
        onResize={setWidth}
        onDoubleClick={toggle}
        onDragChange={setSidebarResizing}
      />
      {/* 右列整体：标题栏/内容只属于主区，侧栏整高贯通窗口（融合骨架）。
          壳层不提供全局状态栏，页面自行承载必要信息，避免无内容页底部留空条 */}
      <div className="grid min-w-0 grid-rows-[var(--tau-titlebar-h)_minmax(0,1fr)]">
        <Titlebar />
        {/* 正文与 AI 对话辅助栏；覆盖浮层以本行为定位上下文。
            横向 clip：辅助栏收起时滑出右缘，不撑出滚动区（纵向不裁，保留卡片阴影）。
            min-w-0 必需：clip 不是滚动容器，不会清零自动最小宽度，页面内容（nowrap 长标题等）
            的 min-content 会经隐式 auto 列轨道把整列连同标题栏撑出窗口 */}
        <div className="relative flex min-h-0 min-w-0 overflow-x-clip">
          <main
            className={cn(
              "min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto",
              assistExpanded && "invisible"
            )}
          >
            <PageHost state={state} />
          </main>
          <AssistDock />
        </div>
      </div>
      {chatEnabled && <ChatShortcuts key={state.back.at(-1)?.id} />}
      {/* 全局命令面板浮层（Ctrl+K）：fixed 定位，须在 PageProvider 内使用导航 */}
      <SearchPalette />
      {/* 全窗口设置页（Ctrl+,）：壳层浮层，同命令面板挂载模式，铺满窗口含侧栏 */}
      <SettingsScreen />
      {/* 快捷键就地速查浮层（Mod+Shift+/ 或 ?）：上下文感知当前页与全局快捷键 */}
      <ShortcutsOverlay />
      {/* Markdown 导出与批量导入向导（命令面板 / 设置 / 页面导入菜单入口，app/transferStore） */}
      <MarkdownExportHost />
      <ImportWizardHost />
      {/* 插件访问业务数据的授权弹窗：调用时询问，队列逐个显示 */}
      <PluginPermissionPrompt />
      {/* 浏览器伴读：扩展首次连接的授权弹窗、主题上报、打开扩展里保存的卡片 */}
      <BrowserCompanionHost />
      <PiTerminalHost />
      {/* 插件 context.app.pick 的内容选择弹窗 */}
      <PluginEntityPickerHost />
      {/* 插件 context.app.run 打开的导出、演示与协作界面 */}
      <PluginContentActionHost />
      <FlashcardCreationHost />
      {/* 全局通知卡栈（右上角）：协作申请 / 应用更新 / 发布结果等后台事件 */}
      <NotificationHost onItemsChange={onNotificationItemsChange} />
      {/* 通知产生端只在主窗口壳层运行：其余窗口无卡栈可显示，且 App 根运行会绕过
          路由直投（如系统通知窗口自带 Host 会双显） */}
      <JoinRequestNotifications />
      <AutoUpdateChecker />
      <AiTaskNotificationHost />
      <TranscriptionFailureDialog />
      {/* 全局 toast（z 高于命令面板与通知卡栈，面板打开时反馈仍可见） */}
      <ToastHost />
      {DevFloatingBall && (
        <Suspense fallback={null}>
          <DevFloatingBall />
        </Suspense>
      )}
    </div>
  );
}

/** 侧栏拖宽热区（透明，hover/拖动显形；双击折叠）。
 *  拖拽跨阈值切换展开/收起（业界通行语义）：收起态拉宽 ≥ 展开阈值即展开且宽度即时
 *  跟随鼠标；展开态拖窄 ≤ 收起阈值即收起（迟滞 20px 防边界抖动）。收起态未过阈值
 *  的拖拽不落宽度，保留用户上次的展开记忆宽。 */
function SidebarResizer({
  onResize,
  onDoubleClick,
  onDragChange,
}: {
  onResize: (w: number) => void;
  onDoubleClick: () => void;
  onDragChange: (dragging: boolean) => void;
}) {
  const dragging = useRef<{ x: number; startW: number } | null>(null);
  const [active, setActive] = useState(false);

  const endDrag = useCallback(() => {
    dragging.current = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    setActive(false);
    onDragChange(false);
  }, [onDragChange]);

  // pointer capture：拖出窗口边界事件不丢，无需 window 级监听
  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const drag = dragging.current;
      if (!drag) return;
      const raw = drag.startW + e.clientX - drag.x;
      const s = useShellStore.getState();
      if (s.sidebarCollapsed) {
        if (raw >= SIDEBAR_EXPAND_W) {
          s.setSidebarCollapsed(false);
          onResize(raw);
        }
      } else if (raw <= SIDEBAR_COLLAPSE_W) {
        s.setSidebarCollapsed(true);
      } else {
        onResize(raw);
      }
    },
    [onResize]
  );

  return (
    <div
      className={clsx("hover:bg-hover cursor-col-resize rounded-[2px]", active && "bg-hover")}
      title="拖动调整侧边栏宽度，双击折叠"
      onPointerDown={e => {
        // 起始宽度读 store 实况：收起态从图标列宽起算（读 ComputedStyle 会拿到 :root 静态默认值）
        const s = useShellStore.getState();
        dragging.current = {
          x: e.clientX,
          startW: s.sidebarCollapsed ? SIDEBAR_COLLAPSED_W : s.sidebarWidth,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.style.userSelect = "none";
        document.body.style.cursor = "col-resize";
        setActive(true);
        onDragChange(true);
        e.preventDefault();
      }}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={onDoubleClick}
    />
  );
}
