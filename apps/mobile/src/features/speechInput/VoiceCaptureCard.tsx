import { useVoiceCaptureI18n } from "./capture-i18n";
import { useEffect, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@tau/ui";
import { Z_INDEX } from "../../router/zIndex";
import { splitPreviewText } from "./dictationPreview";

export type VoiceCaptureCardProps = {
  open: boolean;
  connecting: boolean;
  startedAt: number | null;
  preview: string;
  cancelArmed: boolean;
  /** ✕ 节点：手势层据此计算命中区 */
  cancelTargetRef?: Ref<HTMLDivElement>;
  position: { top: string } | { bottom: string };
};

function useElapsed(startedAt: number | null, running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);
  return startedAt === null ? 0 : Math.max(0, now - startedAt);
}

/** 取消靶区朝向触发按钮远离的一侧，顶栏下滑取消，底栏上滑取消。 */
export function VoiceCaptureCard(props: VoiceCaptureCardProps) {
  const { t, locale } = useVoiceCaptureI18n();
  const { open, connecting, startedAt, preview, cancelArmed, cancelTargetRef, position } = props;
  const fromTop = "top" in position;
  const elapsed = useElapsed(startedAt, open);
  if (!open) return null;
  const seconds = Math.floor(elapsed / 1000);
  const { stable, tail } = splitPreviewText(preview);
  return createPortal(
    <div
      data-voice-capture=""
      data-no-tab-swipe
      aria-live="polite"
      className="pointer-events-none fixed inset-0"
      style={{ zIndex: Z_INDEX.POPOVER }}
    >
      <div className="dictation-scrim absolute inset-0" aria-hidden />
      <div
        className={cn(
          "absolute inset-x-4 flex items-center",
          fromTop ? "flex-col-reverse" : "flex-col"
        )}
        style={position}
      >
        <div
          ref={cancelTargetRef}
          aria-label={t(fromTop ? "cancelTarget.down" : "cancelTarget")}
          className={cn(
            "shadow-float flex items-center justify-center rounded-full transition-all duration-150 ease-tau-out",
            fromTop ? "mt-4" : "mb-4",
            cancelArmed
              ? "bg-danger h-[64px] w-[64px] text-white"
              : "bg-surface text-ink-2 h-12 w-12"
          )}
        >
          <X size={cancelArmed ? 26 : 20} strokeWidth={2.2} aria-hidden />
        </div>
        <div
          className={cn(
            "shadow-float w-full rounded-[18px] px-4 py-3.5 transition-colors duration-150",
            cancelArmed ? "bg-danger-soft" : "bg-surface"
          )}
        >
          <div className="text-ink-2 flex items-center gap-1.5 text-[13px] font-semibold tabular-nums">
            <span
              aria-hidden
              className={cn(
                "h-2 w-2 rounded-full",
                cancelArmed || connecting ? "bg-ink-3" : "bg-accent animate-pulse"
              )}
            />
            {connecting
              ? t("connecting")
              : `${Math.floor(seconds / 60).toLocaleString(locale, { useGrouping: false })}:${(seconds % 60).toLocaleString(locale, { minimumIntegerDigits: 2, useGrouping: false })}`}
          </div>
          <p
            className={cn(
              "mt-2 min-h-[1.6em] text-[15px] leading-relaxed",
              fromTop && "line-clamp-4",
              cancelArmed && "line-through opacity-40"
            )}
          >
            {preview ? (
              <>
                <span className="text-ink-2">{stable}</span>
                <span className="text-ink-3">{tail}</span>
              </>
            ) : (
              <span className="text-ink-3">{t("listening")}</span>
            )}
          </p>
          <div
            className={cn(
              "mt-2 text-[12px]",
              cancelArmed ? "text-danger font-semibold" : "text-ink-3"
            )}
          >
            {t(cancelArmed ? "cancel" : fromTop ? "saveHint.down" : "saveHint")}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
