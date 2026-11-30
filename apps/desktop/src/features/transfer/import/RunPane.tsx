/**
 * 导入中：只列这次真的会经过的阶段，计数来自真实进度；右侧累计已经写入资料库的内容。
 */

import { Check } from "lucide-react";
import { cn } from "@tau/ui";
import type { ImportPhase, ImportPlan } from "@tau/content-import";
import type { Committed, Destination, ReviewDraft, RunProgress } from "./importFlow";
import { useImportText } from "./useImportText";

const ORDER: ImportPhase[] = ["assets", "docs", "links", "tables"];

/** 计划里实际会经过的阶段：没有附件 / 链接 / 选中表格时不显示对应阶段 */
export function plannedPhases(plan: ImportPlan, draft: ReviewDraft): ImportPhase[] {
  const docs = plan.docs.filter(doc => draft.selected.has(doc.key));
  return ORDER.filter(phase =>
    phase === "assets"
      ? docs.some(doc => doc.assetKeys.length > 0)
      : phase === "docs"
        ? docs.length > 0
        : phase === "links"
          ? docs.some(doc => doc.linkCount > 0)
          : draft.tables.size > 0
  );
}

export function RunPane({
  plan,
  draft,
  progress,
  committed,
}: {
  plan: ImportPlan;
  draft: ReviewDraft;
  progress?: RunProgress;
  committed: Committed;
}) {
  const { t, number, docs } = useImportText();
  const phases = plannedPhases(plan, draft);
  const current = progress ? phases.indexOf(progress.phase) : 0;
  const kind: Destination["kind"] = draft.destination.kind;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_280px] gap-8 px-[22px] pt-2 pb-3 max-[720px]:grid-cols-1">
      <ol className="flex flex-col gap-1" aria-live="polite">
        {phases.map((phase, index) => {
          const state = index < current ? "done" : index === current ? "active" : "pending";
          const live = state === "active" && progress?.phase === phase ? progress : undefined;
          const name = t(`run.phase.${phase}`);
          return (
            <li
              key={phase}
              className="grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 py-2.5"
            >
              <span
                className={cn(
                  "grid size-[18px] place-items-center rounded-full border-[1.5px]",
                  state === "done" && "bg-ok-soft text-ok border-transparent",
                  state === "active" && "border-accent",
                  state === "pending" && "border-line-1"
                )}
              >
                {state === "done" && <Check className="size-[11px]" strokeWidth={2.5} />}
                {state === "active" && <i className="bg-accent block size-2 rounded-full" />}
              </span>
              <span className={cn(state === "pending" ? "text-ink-3" : "text-ink-1 font-semibold")}>
                {name}
              </span>
              <span
                className={cn(
                  "text-tau-meta tabular-nums",
                  state === "active" ? "text-ink-1" : "text-ink-3"
                )}
              >
                {state === "done"
                  ? t("run.done")
                  : live
                    ? `${number(live.done)} / ${number(live.total)}`
                    : state === "active"
                      ? t("run.preparing")
                      : t("run.waiting")}
              </span>
              {live && live.total > 0 && (
                <div
                  role="progressbar"
                  aria-label={name}
                  aria-valuemin={0}
                  aria-valuemax={live.total}
                  aria-valuenow={live.done}
                  className="bg-track col-[2/4] h-1 overflow-hidden rounded-full"
                >
                  <i
                    className="bg-accent block h-full rounded-full transition-[width] duration-200"
                    style={{ width: `${(live.done / live.total) * 100}%` }}
                  />
                </div>
              )}
              {live?.label && (
                <span className="text-ink-3 text-tau-meta col-[2/4] truncate">
                  {t("run.current", { label: live.label })}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <aside className="bg-hover flex flex-col gap-2.5 self-start rounded-[12px] px-4 py-3.5">
        <span className="text-ink-3 text-tau-meta">{t("run.committed")}</span>
        <span className="text-ink-1 text-[26px] leading-tight font-[650] tabular-nums">
          {docs(committed.docs, kind)}
        </span>
        <hr className="border-line-1" />
        <div className="text-ink-2 text-tau-meta flex justify-between">
          <span>{t("run.assets")}</span>
          <span className="tabular-nums">{number(committed.assets)}</span>
        </div>
        <div className="text-ink-2 text-tau-meta flex justify-between">
          <span>{t("run.issues")}</span>
          <span className="tabular-nums">{number(committed.issues)}</span>
        </div>
        <hr className="border-line-1" />
        <span className="text-ink-3 text-tau-meta">{t("run.note")}</span>
      </aside>
    </div>
  );
}
