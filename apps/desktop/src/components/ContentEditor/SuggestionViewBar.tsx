/**
 * 正文处于「查看改动」态时的顶部退出条：
 * 显式「退出查看」按钮 + Esc 退场（页面内走 LIFO 浮层仲裁，独立窗口回退到窗口按键）。
 */

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@tau/ui";
import { usePageOptional } from "@/page/PageProvider";
import { agentColorStyle } from "@/services/agent-identity";
import { useSuggestionI18n } from "@/components/ContentReview/i18n";
import type { ActiveSuggestionView } from "./ScopedEditMarks";

export function SuggestionViewBar({
  view,
  onExit,
}: {
  view: ActiveSuggestionView;
  onExit: () => void;
}) {
  const { t } = useSuggestionI18n();
  const registerOverlayDismiss = usePageOptional()?.registerOverlayDismiss;
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;

  useEffect(() => {
    if (registerOverlayDismiss) return registerOverlayDismiss(() => onExitRef.current());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      onExitRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [registerOverlayDismiss]);

  return (
    <div
      role="status"
      data-suggestion-view-bar={view.id}
      style={agentColorStyle(view.agent)}
      className="bg-page border-line-1 shadow-card rounded-tau-md text-tau-meta sticky top-2 z-20 mb-3 flex items-center gap-2 border px-3 py-1.5"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--agent)]" />
      <span className="text-ink-1 min-w-0 flex-1 truncate font-medium">
        {t(`view.${view.style}`, { agent: view.agent })}
      </span>
      <Button size="sm" variant="ghost" icon={X} onClick={onExit}>
        {t("view.exit")}
      </Button>
    </div>
  );
}
