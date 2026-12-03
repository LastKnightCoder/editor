import { useEffect, useState } from "react";
import { useActionsI18n } from "../actions.i18n";
import { PortalScope } from "@tau/ui";
import { useCompanion } from "../state/store";
import { useController } from "./context";
import { Orb } from "./Orb";
import { SelectionToolbar } from "./SelectionToolbar";
import { MarginMarkers, NoteEditor } from "./Annotations";
import { QuickBubble } from "./QuickBubble";
import { Panel } from "./Panel";
import { RegionPickerOverlay } from "./RegionPickerOverlay";

const prefersDark = () => matchMedia("(prefers-color-scheme: dark)").matches;

/** 伴读根：主题跟随 Tau（未连接时用暖纸 + 系统明暗），全部浮层渲染在 shadow root 内 */
export function App() {
  const appearance = useCompanion(state => state.status.appearance);
  const hidden = useCompanion(state => state.hiddenOnSite);
  const panelOpen = useCompanion(state => state.panelOpen);
  return (
    <div
      className="tau-root font-tau text-tau-body text-ink-1 antialiased"
      data-theme={appearance?.theme ?? "paper"}
      data-mode={appearance?.mode ?? (prefersDark() ? "dark" : "light")}
    >
      <PortalScope>
        {(!hidden || panelOpen) && <Orb />}
        <MarginMarkers />
        <SelectionToolbar />
        <NoteEditor />
        <QuickBubble />
        <RegionPickerOverlay />
        <Panel />
        <Coach />
        <Toast />
      </PortalScope>
    </div>
  );
}

function Coach() {
  const { t } = useActionsI18n();
  const controller = useController();
  const seen = useCompanion(state => state.coachSeen);
  const side = useCompanion(state => state.side);
  const ratio = useCompanion(state => state.orbRatio);
  const panelOpen = useCompanion(state => state.panelOpen);
  if (seen || panelOpen) return null;
  return (
    <div
      className="bg-surface shadow-float animate-tau-pop rounded-tau-md fixed z-[31] w-[248px] px-3.5 pt-3.5 pb-3"
      style={{
        top: Math.max(12, ratio * innerHeight - 150),
        [side === "right" ? "right" : "left"]: 60,
      }}
    >
      <h4 className="text-tau-body-lg text-ink-1 mb-1 font-semibold">{t("coach.title")}</h4>
      <p className="text-tau-meta text-ink-2 mb-2.5">{t("coach.body")}</p>
      <div className="flex items-center justify-between">
        <span className="text-tau-tiny text-ink-3 border-line-1 rounded-[5px] border px-1.5 font-mono">
          {t("coach.shortcut")}
        </span>
        <button
          type="button"
          onClick={() => controller.dismissCoach()}
          className="border-line-1 text-ink-2 hover:bg-hover text-tau-sm rounded-tau-sm h-[26px] border px-2.5"
        >
          {t("coach.dismiss")}
        </button>
      </div>
    </div>
  );
}

function Toast() {
  const toast = useCompanion(state => state.toast);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!toast) {
      setHover(false);
      setFocused(false);
      return;
    }
    if (toast.action && (hover || focused)) return;
    const timer = setTimeout(
      () => {
        if (useCompanion.getState().toast === toast) useCompanion.setState({ toast: null });
      },
      toast.action ? 4000 : 2400
    );
    return () => clearTimeout(timer);
  }, [toast, hover, focused]);
  if (!toast) return null;
  return (
    <div
      role="status"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className="bg-ink-1 text-surface shadow-float animate-tau-pop text-tau-meta fixed bottom-7 left-1/2 z-50 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-3 rounded-[10px] px-3.5 py-2"
    >
      <span className="min-w-0 break-words">{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            const run = toast.action?.onClick;
            useCompanion.setState({ toast: null });
            run?.();
          }}
          className="text-surface shrink-0 font-semibold underline underline-offset-2 hover:opacity-85"
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
