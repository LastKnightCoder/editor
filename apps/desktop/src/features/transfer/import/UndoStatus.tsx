import { AlertTriangle } from "lucide-react";
import type { UndoState } from "./useUndoImport";
import { useImportText } from "./useImportText";

/** 撤销进度与未完成说明；idle 时不渲染 */
export function UndoStatus({ state }: { state: UndoState }) {
  const { t, number, count } = useImportText();
  if (state.phase === "idle") return null;
  if (state.phase === "running")
    return (
      <div className="flex flex-col gap-1.5" aria-live="polite">
        <span className="text-ink-1 tabular-nums">
          {t("undo.running", { done: number(state.done), total: number(state.total) })}
        </span>
        <div
          role="progressbar"
          aria-label={t("undo.action")}
          aria-valuemin={0}
          aria-valuemax={state.total}
          aria-valuenow={state.done}
          className="bg-track h-1 overflow-hidden rounded-full"
        >
          <i
            className="bg-danger block h-full rounded-full transition-[width] duration-200"
            style={{ width: state.total ? `${(state.done / state.total) * 100}%` : "0%" }}
          />
        </div>
      </div>
    );
  const error = state.error;
  return (
    <div
      role="alert"
      className="bg-danger-soft text-ink-1 text-tau-meta flex gap-2.5 rounded-[10px] px-3 py-2.5"
    >
      <AlertTriangle className="text-danger mt-0.5 size-[15px] shrink-0" strokeWidth={1.75} />
      <div className="min-w-0">
        <b className="block">
          {state.phase === "partial" ? count("undo.partial", state.remaining) : t("undo.failed")}
        </b>
        {state.phase === "partial" && <span className="text-ink-2">{t("undo.partialHint")}</span>}
        {error && (
          <details className="mt-1.5" open={state.phase === "failed"}>
            <summary className="text-ink-3 cursor-pointer">{t("common.details")}</summary>
            <span className="font-tau-mono text-ink-2 break-all">{error}</span>
          </details>
        )}
      </div>
    </div>
  );
}
