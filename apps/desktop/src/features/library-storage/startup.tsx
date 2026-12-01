import { CircleCheck } from "lucide-react";
import { ProgressBar } from "@tau/ui";
import type { LibraryMoveState } from "@/commands/contracts/library-storage";
import { useLibraryStorageI18n } from "./i18n";
import {
  formatBytes,
  libraryDisplayName,
  MOVE_STEP_COUNT,
  moveStep,
  moveSwitched,
} from "./move-state";
import { Banner, FlowTrack, GateFrame, GateHeading, Route, StepList } from "./parts";

/** 业务数据库打开前的迁移页。没有按钮：不提供暂停或取消，完成后自动进入应用。 */
export function LibraryMigrationStartup({ operation }: { operation: LibraryMoveState }) {
  const { t } = useLibraryStorageI18n();
  const step = moveStep(operation.phase);
  const labels = Array.from({ length: MOVE_STEP_COUNT }, (_, index) =>
    t(`startup.step${index}` as "startup.step0")
  );
  const { activity } = operation;
  const [done, total] = activity
    ? [activity.doneBytes, activity.totalBytes]
    : step === 1
      ? [operation.copiedBytes, operation.totalBytes]
      : [0, 0];
  const known = total > 0;
  const percent = known ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  const amount = { done: formatBytes(done), total: formatBytes(total) };
  const headline = activity
    ? known
      ? t("startup.activityProgress", {
          activity: t(`startup.activity.${activity.kind}`),
          ...amount,
        })
      : t("startup.activityPending", { activity: t(`startup.activity.${activity.kind}`) })
    : known
      ? t("startup.copying", { copied: amount.done, total: amount.total })
      : step === 1
        ? t("startup.copyingUnknown")
        : t("startup.current", { step: labels[step] });
  const switched = moveSwitched(operation.phase);

  return (
    <GateFrame>
      <section aria-live="polite">
        <GateHeading
          title={t("startup.title", { name: libraryDisplayName(operation.request.name) })}
          lead={operation.interrupted ? t("startup.resumed") : t("startup.lead")}
        />
        <Route
          rows={[
            { label: t("startup.from"), path: operation.sourceRoot },
            { label: t("startup.to"), accent: true, path: operation.request.target },
          ]}
        />
        <div className="mt-5">
          <div className="text-tau-sm mb-2 flex justify-between gap-3">
            <span className="text-ink-1 min-w-0 font-medium">{headline}</span>
            {known && <span className="text-ink-2 tabular-nums">{percent}%</span>}
          </div>
          {known ? (
            <ProgressBar value={percent} label={headline} />
          ) : (
            <FlowTrack label={headline} />
          )}
        </div>
        <div className="mt-4">
          <StepList labels={labels} current={step} note={known ? `${percent}%` : undefined} />
        </div>
        <Banner tone="plain" icon={switched ? CircleCheck : undefined} className="mt-5">
          {switched ? (
            <>
              <b>{t("startup.switched")}</b>
              {t("startup.switchedBody")}
            </>
          ) : (
            t("startup.hint")
          )}
        </Banner>
      </section>
    </GateFrame>
  );
}
