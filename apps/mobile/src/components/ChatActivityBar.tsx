// 跨页「进行中 / 待确认」回返条：常态零占位，仅当前库有待审批 / AI 提问 / 后台生成且不在聊天页时露出。
// 紧凑档 Tab 根贴在 AppDock 上沿，普通非编辑二级页贴安全区上沿；中等与宽档在右工作区底端居中。

import { ChevronRight } from "lucide-react";
import { isTabRoot, useRouterContext } from "../router";
import { useWindowClass } from "../router/windowClass";
import { useKeyboardViewport } from "./KeyboardViewportProvider";
import { useMobileI18n } from "../services/i18n-react";
import { useActiveChatActivity } from "./useActiveChatActivity";

/** 已在对话流内或底部有编辑器/专注控件的页面不叠加回返条 */
const HIDDEN_PAGES = new Set([
  "aiChat",
  "aiContentChat",
  "aiChatHistory",
  "contentDetail",
  "articleEditor",
  "projectDocEditor",
  "collabEditor",
  "calendarEventEdit",
  "flashcardCardEdit",
  "todoDetail",
  "todo",
  "feedbackThread",
  "projectDetail",
  "flashcardDeck",
  "quickCapture",
  "flashcardReview",
  "pomodoro",
]);

export function ChatActivityBar() {
  const { t } = useMobileI18n();
  const activity = useActiveChatActivity();
  const { state, navigator } = useRouterContext();
  const windowClass = useWindowClass();
  const { isKeyboardVisible } = useKeyboardViewport();

  if (!activity || isKeyboardVisible) return null;
  if (state.overlays.entries.length > 0) return null;

  const entries = state.screens.entries;
  const topKey = entries[entries.length - 1]?.key ?? "home";
  if (HIDDEN_PAGES.has(topKey)) return null;

  const onTabRoot = isTabRoot(topKey);
  const compact = windowClass === "compact";
  const urgent = activity.kind === "approval" || activity.kind === "question";
  const prefix =
    activity.kind === "approval"
      ? t("chatBar.approval")
      : activity.kind === "question"
        ? t("chatBar.question")
        : t("chatBar.running");
  const actionLabel =
    activity.kind === "approval"
      ? t("chatBar.action.approval")
      : activity.kind === "question"
        ? t("chatBar.action.question")
        : t("chatBar.action.running");

  const openSession = () => {
    if (activity.content) {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const entry = entries[i];
        if (
          entry.key === "aiContentChat" &&
          entry.params.contentId === activity.content.contentId &&
          (!entry.params.sessionId || entry.params.sessionId === activity.sessionId)
        ) {
          if (navigator.popTo(entry.key, entry.params)) return;
        }
      }
    }
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry.key === "aiChat" && entry.params.sessionId === activity.sessionId) {
        if (navigator.popTo("aiChat", entry.params)) return;
      }
    }
    if (activity.content)
      navigator.push("aiContentChat", { ...activity.content, sessionId: activity.sessionId });
    else navigator.push("aiChat", { sessionId: activity.sessionId });
  };

  return (
    <div
      data-no-tab-swipe
      className="pointer-events-none fixed"
      style={{
        // 位于 screen(<=40) 之上，低于 Dock/菜单遮罩(44/45) 与浮层(50)
        zIndex: 43,
        left: compact ? "14px" : "calc(var(--screen-inset-left) + 16px)",
        right: compact ? "14px" : "16px",
        bottom:
          compact && onTabRoot
            ? "calc(var(--dock-visual-height) + 8px)"
            : compact
              ? "calc(var(--mobile-safe-bottom) + 12px)"
              : "calc(var(--mobile-safe-bottom) + 16px)",
      }}
    >
      <button
        type="button"
        onClick={openSession}
        className={`bg-surface shadow-lift pointer-events-auto mx-auto flex h-10 w-full items-center gap-2.5 rounded-[14px] border px-3 text-left transition-opacity active:opacity-85 ${
          compact ? "" : "max-w-[460px]"
        }`}
        style={{
          borderColor: urgent
            ? "color-mix(in srgb, var(--tau-danger) 42%, var(--tau-line-1))"
            : "var(--tau-line-1)",
        }}
      >
        <span
          aria-hidden="true"
          className={`h-2 w-2 shrink-0 rounded-full ${
            urgent ? "bg-danger" : "bg-accent pulse-soft"
          }`}
        />
        <span className="text-ink-1 min-w-0 flex-1 truncate text-[13px] font-semibold">
          {activity.title ? `${prefix} · ${activity.title}` : prefix}
        </span>
        {activity.activeCount > 1 && (
          <span className="text-ink-3 shrink-0 text-[11.5px] font-medium tabular-nums">
            {t("chatBar.more", { count: activity.activeCount })}
          </span>
        )}
        <span
          className={`flex shrink-0 items-center gap-0.5 text-[12px] font-bold ${
            urgent ? "text-danger" : "text-accent-text"
          }`}
        >
          {actionLabel}
          <ChevronRight size={14} strokeWidth={2.3} aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}
