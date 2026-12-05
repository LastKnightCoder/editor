import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Cpu, Sparkles } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { Button, Dialog, DialogBody, cn, toast } from "@tau/ui";
import { upgradeVLProjectResources } from "@/commands/vibe-learning";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import type { VLProjectUpgradeBatch, VLProjectUpgradeStatus } from "@/types/vibe-learning";
import { computeUpgradeCounts, isUpgradePhaseActive, type UpgradeMode } from "./upgradeCounts";

const t = notebookTranslator.t;

interface IndexUpgradeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  mainDbName: string;
  status: VLProjectUpgradeStatus | null;
  initialMode?: UpgradeMode;
  statusError: boolean;
  onRefreshStatus: () => Promise<void>;
  onBatchStarted: (batch: VLProjectUpgradeBatch) => void;
  onStop: () => Promise<void>;
}

export function IndexUpgradeDialog({
  open,
  onOpenChange,
  projectId,
  mainDbName,
  status,
  initialMode = "missing",
  statusError,
  onRefreshStatus,
  onBatchStarted,
  onStop,
}: IndexUpgradeDialogProps) {
  useNotebookI18n();
  const [mode, setMode] = useState<UpgradeMode>(initialMode);
  const [includeCards, setIncludeCards] = useState(true);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  const modeName = useId();
  const detailsId = useId();
  const scope = JSON.stringify([mainDbName.replace(/\.db$/, ""), projectId]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const initialized = useRef<string | null>(null);

  const counts = useMemo(() => computeUpgradeCounts(status), [status]);
  const hasCardModel = Boolean(status?.cardModel);
  const refreshStatus = useMemoizedFn(onRefreshStatus);

  const defaultSelection = useMemoizedFn((nextMode: UpgradeMode): Set<number> => {
    if (nextMode === "cards-only") return new Set(counts.missingCards.map(r => r.resourceId));
    if (nextMode === "all") return new Set(counts.ready.map(r => r.resourceId));
    return new Set(counts.needAny.map(r => r.resourceId));
  });

  useEffect(() => {
    if (!open) {
      initialized.current = null;
      return;
    }
    void refreshStatus();
  }, [open, scope, refreshStatus]);

  useEffect(() => {
    setSubmitting(false);
  }, [scope]);

  useEffect(() => {
    if (!open || !status || initialized.current === scope) return;
    initialized.current = scope;
    const resolvedMode: UpgradeMode =
      initialMode === "cards-only" && counts.missingCards.length > 0 && hasCardModel
        ? "cards-only"
        : initialMode === "all" || counts.needAny.length === 0
          ? "all"
          : "missing";
    setMode(resolvedMode);
    setIncludeCards(hasCardModel);
    setDetailOpen(false);
    setSelectedIds(defaultSelection(resolvedMode));
  }, [open, scope, status, initialMode, counts, hasCardModel, defaultSelection]);

  const activeBatchItems = status?.batch?.resources ?? [];
  const isRunning = activeBatchItems.some(item => isUpgradePhaseActive(item.phase));

  const eligibleBase = useMemo(() => {
    if (mode === "cards-only") return counts.missingCards;
    if (mode === "all") return counts.ready;
    return counts.needAny;
  }, [mode, counts.missingCards, counts.ready, counts.needAny]);

  const selectedTargets = useMemo(
    () => eligibleBase.filter(r => selectedIds.has(r.resourceId)),
    [eligibleBase, selectedIds]
  );

  const plan = useMemo(() => {
    const indexIds: number[] = [];
    const cardIds: number[] = [];
    for (const r of selectedTargets) {
      const needIndex = mode === "all" || (mode === "missing" && !r.indexUpToDate);
      const wantCard =
        hasCardModel &&
        (mode === "cards-only" || (includeCards && (mode === "all" || !r.hasCard || needIndex)));
      if (needIndex) indexIds.push(r.resourceId);
      if (wantCard) cardIds.push(r.resourceId);
    }
    return {
      indexIds,
      cardIds,
      totalCount: new Set([...indexIds, ...cardIds]).size,
    };
  }, [selectedTargets, mode, hasCardModel, includeCards]);

  const handleSelectMode = (nextMode: UpgradeMode, disabled: boolean) => {
    if (disabled) return;
    setMode(nextMode);
    setSelectedIds(defaultSelection(nextMode));
  };

  const toggleResource = (resourceId: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(resourceId)) next.delete(resourceId);
      else next.add(resourceId);
      return next;
    });
  };

  const handleStart = useMemoizedFn(async () => {
    if (plan.totalCount === 0 || submitting || statusError) return;
    setSubmitting(true);
    try {
      const result = await upgradeVLProjectResources({
        projectId,
        mainDbName,
        indexResourceIds: plan.indexIds,
        cardResourceIds: plan.cardIds,
        forceCardRefresh: mode === "all",
      });
      const queuedIds = Array.from(
        new Set([...result.queuedIndexIds, ...result.queuedCardOnlyIds])
      );
      if (scopeRef.current !== scope) return;
      if (result.batch) onBatchStarted(result.batch);
      if (queuedIds.length > 0) {
        toast.success(t("upgrade.startedToast", { amount: queuedIds.length }));
      }
      if (result.skippedIds.length > 0)
        toast.info(t("upgrade.skippedToast", { amount: result.skippedIds.length }));
      void refreshStatus();
    } catch (error) {
      if (scopeRef.current !== scope) return;
      console.error("Upgrade project resources failed:", error);
      toast.error(t("upgrade.failedToast"));
    } finally {
      if (scopeRef.current === scope) setSubmitting(false);
    }
  });

  const detailBase = useMemo(() => {
    if (mode === "cards-only") return counts.missingCards;
    if (mode === "missing")
      return counts.all.filter(r => !r.ready || !r.indexUpToDate || !r.hasCard);
    return counts.all;
  }, [mode, counts.missingCards, counts.all]);

  const doneCount = activeBatchItems.filter(item => !isUpgradePhaseActive(item.phase)).length;
  const totalRunCount = activeBatchItems.length;
  const progressPct = totalRunCount > 0 ? Math.round((doneCount / totalRunCount) * 100) : 0;

  const modes: Array<{
    id: UpgradeMode;
    title: string;
    desc: string;
    recommended: boolean;
    disabled: boolean;
  }> = [
    {
      id: "missing",
      title: t("upgrade.modeMissingTitle"),
      desc:
        counts.needAny.length > 0
          ? t("upgrade.modeMissingDesc", {
              indexCount: counts.legacyIndex.length,
              cardCount: counts.missingCards.length,
            })
          : t("upgrade.modeMissingDone"),
      recommended: counts.needAny.length > 0,
      disabled: counts.needAny.length === 0,
    },
    {
      id: "cards-only",
      title: t("upgrade.modeCardsTitle"),
      desc: !hasCardModel
        ? t("upgrade.modeCardsNoModel")
        : counts.missingCards.length > 0
          ? t("upgrade.modeCardsDesc", { amount: counts.missingCards.length })
          : t("upgrade.modeCardsDone"),
      recommended: false,
      disabled: counts.missingCards.length === 0 || !hasCardModel,
    },
    {
      id: "all",
      title: t("upgrade.modeAllTitle"),
      desc: t("upgrade.modeAllDesc", { amount: counts.ready.length }),
      recommended: false,
      disabled: counts.ready.length === 0,
    },
  ];

  const cardSlotLabel =
    status?.cardModel?.slot === "contentMetadata"
      ? t("upgrade.cardModelSlotMeta")
      : t("upgrade.cardModelSlotChat");

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("upgrade.dialogTitle")}
      icon={<Sparkles className="size-4" strokeWidth={1.75} />}
      subtitle={t("upgrade.dialogSubtitle")}
      width={508}
      impact={
        isRunning
          ? t("upgrade.runningHint")
          : plan.totalCount > 0
            ? t("upgrade.footerImpact", { amount: plan.totalCount })
            : t("upgrade.footerEmpty")
      }
      footer={
        isRunning ? (
          <>
            <Button variant="secondary" size="sm" onClick={() => void onStop()}>
              {t("upgrade.runningStop")}
            </Button>
            <Button variant="primary" size="sm" onClick={() => onOpenChange(false)}>
              {t("upgrade.runningBackground")}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={Sparkles}
              loading={submitting}
              disabled={plan.totalCount === 0 || statusError}
              onClick={() => void handleStart()}
            >
              {plan.totalCount > 0
                ? t("upgrade.start", { amount: plan.totalCount })
                : t("upgrade.noneNeeded")}
            </Button>
          </>
        )
      }
    >
      <DialogBody>
        {statusError && (
          <div
            role="alert"
            className="text-warn mb-3 flex items-center justify-between gap-2 text-[12px]"
          >
            <span>{t("upgrade.statusFailed")}</span>
            <Button variant="secondary" size="sm" onClick={() => void refreshStatus()}>
              {t("upgrade.retryStatus")}
            </Button>
          </div>
        )}
        {!isRunning && activeBatchItems.some(item => item.phase === "failed") && (
          <p role="status" className="text-danger mb-3 text-[12px]">
            {t("upgrade.batchFailed", {
              amount: activeBatchItems.filter(item => item.phase === "failed").length,
            })}
          </p>
        )}
        {!isRunning && activeBatchItems.some(item => item.phase === "cancelled") && (
          <p role="status" className="text-ink-3 mb-3 text-[12px]">
            {t("upgrade.batchCancelled", {
              amount: activeBatchItems.filter(item => item.phase === "cancelled").length,
            })}
          </p>
        )}
        {isRunning ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between text-[12.5px] font-medium">
              <span className="text-ink-1">{t("upgrade.runningTitle")}</span>
              <span className="text-accent-text tabular-nums">
                {doneCount} / {totalRunCount}（{progressPct}%）
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={t("upgrade.runningTitle")}
              aria-valuemin={0}
              aria-valuemax={totalRunCount}
              aria-valuenow={doneCount}
              className="bg-accent-soft h-1 overflow-hidden rounded-full"
            >
              <div
                className="bg-accent h-full rounded-full transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="border-line-1 divide-line-2 bg-surface divide-y overflow-hidden rounded-[9px] border">
              {activeBatchItems.map(item => {
                const phase = item.phase;
                const phaseLabel =
                  phase === "indexing"
                    ? t("upgrade.phaseIndexing")
                    : phase === "card"
                      ? t("upgrade.phaseCard")
                      : phase === "queued"
                        ? t("upgrade.phaseQueued")
                        : phase === "failed"
                          ? t("upgrade.phaseFailed")
                          : phase === "cancelled"
                            ? t("upgrade.phaseCancelled")
                            : t("upgrade.phaseDone");
                return (
                  <div
                    key={item.resourceId}
                    className={cn(
                      "flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] transition-colors",
                      (phase === "indexing" || phase === "card") && "bg-accent-soft/45"
                    )}
                  >
                    <span className="text-ink-1 min-w-0 flex-1 truncate">{item.name}</span>
                    <span
                      className={cn(
                        "shrink-0 text-[11.5px]",
                        phase === "indexing" || phase === "card"
                          ? "text-accent-text font-medium"
                          : phase === "failed"
                            ? "text-danger"
                            : phase === "completed"
                              ? "text-ok"
                              : "text-ink-3"
                      )}
                    >
                      {phaseLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            {/* 三格现状概览 */}
            <div className="grid grid-cols-3 gap-2">
              <div className="border-line-1 bg-hover/40 rounded-[9px] border px-3 py-2">
                <div className="text-ink-3 text-[11px]">{t("upgrade.statIndexLabel")}</div>
                <div
                  className={cn(
                    "mt-0.5 text-[14px] font-semibold tabular-nums",
                    counts.legacyIndex.length > 0 ? "text-accent-text" : "text-ok"
                  )}
                >
                  {counts.legacyIndex.length > 0
                    ? t("upgrade.statIndexPending", { amount: counts.legacyIndex.length })
                    : t("upgrade.statIndexFresh")}
                </div>
                <div className="text-ink-3 mt-0.5 text-[11px]">{t("upgrade.statIndexDesc")}</div>
              </div>
              <div className="border-line-1 bg-hover/40 rounded-[9px] border px-3 py-2">
                <div className="text-ink-3 text-[11px]">{t("upgrade.statCardLabel")}</div>
                <div
                  className={cn(
                    "mt-0.5 text-[14px] font-semibold tabular-nums",
                    counts.missingCards.length > 0 ? "text-accent-text" : "text-ok"
                  )}
                >
                  {counts.missingCards.length > 0
                    ? t("upgrade.statCardPending", { amount: counts.missingCards.length })
                    : t("upgrade.statCardFresh")}
                </div>
                <div className="text-ink-3 mt-0.5 text-[11px]">{t("upgrade.statCardDesc")}</div>
              </div>
              <div className="border-line-1 bg-hover/40 rounded-[9px] border px-3 py-2">
                <div className="text-ink-3 text-[11px]">{t("upgrade.statReadyLabel")}</div>
                <div className="text-ink-1 mt-0.5 text-[14px] font-semibold tabular-nums">
                  {counts.ready.length} / {counts.all.length}
                </div>
                <div className="text-ink-3 mt-0.5 text-[11px]">
                  {counts.unready.length > 0
                    ? t("upgrade.statReadySkipped", { amount: counts.unready.length })
                    : t("upgrade.statReadyAll")}
                </div>
              </div>
            </div>

            <fieldset className="flex min-w-0 flex-col gap-1.5">
              <legend className="text-ink-2 mb-1.5 text-[12px] font-medium">
                {t("upgrade.sectionMode")}
              </legend>
              {modes.map(item => {
                const selected = mode === item.id;
                return (
                  <label
                    key={item.id}
                    className={cn(
                      "flex w-full cursor-pointer items-start gap-2.5 rounded-[9px] border px-3 py-2 text-left transition-colors",
                      selected
                        ? "border-accent bg-accent-soft/45"
                        : "border-line-1 bg-surface hover:bg-hover/40",
                      item.disabled && "cursor-not-allowed opacity-50"
                    )}
                  >
                    <input
                      type="radio"
                      name={modeName}
                      value={item.id}
                      checked={selected}
                      disabled={item.disabled}
                      onChange={() => handleSelectMode(item.id, item.disabled)}
                      className="accent-accent mt-0.5 size-3.5 shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="text-ink-1 flex items-center gap-1.5 text-[13px] font-medium">
                        <span>{item.title}</span>
                        {item.recommended && (
                          <span className="bg-accent-soft text-accent-text rounded px-1.5 py-0 text-[10.5px] font-medium">
                            {t("upgrade.recommended")}
                          </span>
                        )}
                      </span>
                      <span className="text-ink-3 mt-0.5 block text-[11.5px]">{item.desc}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            {/* 模型与调用透明区 */}
            <div className="flex flex-col gap-1.5">
              <div className="text-ink-2 text-[12px] font-medium">{t("upgrade.sectionModels")}</div>
              <div className="border-line-1 bg-hover/40 flex flex-col gap-2 rounded-[9px] border px-3 py-2.5 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-3 inline-flex items-center gap-1.5">
                    <Cpu className="size-3.5 shrink-0" strokeWidth={1.75} />
                    {t("upgrade.embeddingLabel")}
                  </span>
                  <span
                    className={cn(
                      "truncate text-right text-[11.5px]",
                      plan.indexIds.length > 0 && status?.embeddingModel
                        ? "text-ink-1 font-mono font-medium"
                        : "text-ink-3"
                    )}
                  >
                    {plan.indexIds.length === 0
                      ? t("upgrade.embeddingUnused")
                      : status?.embeddingModel
                        ? t("upgrade.embeddingUsed", {
                            model: status.embeddingModel,
                            amount: plan.indexIds.length,
                          })
                        : t("upgrade.embeddingNone")}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-3 inline-flex items-center gap-1.5">
                    <Sparkles className="size-3.5 shrink-0" strokeWidth={1.75} />
                    {t("upgrade.cardModelLabel")}
                  </span>
                  <span
                    className={cn(
                      "truncate text-right text-[11.5px]",
                      !hasCardModel
                        ? "text-warn"
                        : plan.cardIds.length > 0
                          ? "text-ink-1 font-mono font-medium"
                          : "text-ink-3"
                    )}
                  >
                    {!hasCardModel
                      ? t("upgrade.cardModelNone")
                      : plan.cardIds.length === 0
                        ? t("upgrade.cardModelUnused")
                        : t("upgrade.cardModelUsed", {
                            slot: cardSlotLabel,
                            model: status?.cardModel?.modelId ?? "",
                            amount: plan.cardIds.length,
                          })}
                  </span>
                </div>

                {mode !== "cards-only" && (
                  <label
                    className={cn(
                      "border-line-1 text-ink-2 flex cursor-pointer items-start gap-2 border-t border-dashed pt-2 text-[11.5px]",
                      !hasCardModel && "cursor-not-allowed opacity-55"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={includeCards && hasCardModel}
                      disabled={!hasCardModel}
                      onChange={e => setIncludeCards(e.target.checked)}
                      className="accent-accent mt-0.5 shrink-0"
                    />
                    <span>{t("upgrade.includeCardsLabel")}</span>
                  </label>
                )}
              </div>
            </div>

            {/* 可展开资料明细 */}
            <div>
              <button
                type="button"
                aria-expanded={detailOpen}
                aria-controls={detailsId}
                onClick={() => setDetailOpen(prev => !prev)}
                className="text-ink-2 hover:text-ink-1 flex w-full cursor-pointer items-center justify-between py-1 text-[12px] transition-colors"
              >
                <span>{t("upgrade.detailToggle", { amount: selectedTargets.length })}</span>
                {detailOpen ? (
                  <ChevronUp className="size-3.5 shrink-0" strokeWidth={1.75} />
                ) : (
                  <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} />
                )}
              </button>
              {detailOpen && (
                <div
                  id={detailsId}
                  className="border-line-1 divide-line-2 bg-surface mt-1.5 max-h-[200px] divide-y overflow-y-auto rounded-[9px] border"
                >
                  {detailBase.map(item => {
                    const checked = item.ready && selectedIds.has(item.resourceId);
                    return (
                      <label
                        key={item.resourceId}
                        className={cn(
                          "flex items-center gap-2 px-2.5 py-1.5 text-[12px]",
                          item.ready ? "cursor-pointer" : "opacity-55"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!item.ready}
                          onChange={() => toggleResource(item.resourceId)}
                          className="accent-accent shrink-0"
                        />
                        <span className="text-ink-1 min-w-0 flex-1 truncate" title={item.name}>
                          {item.name}
                        </span>
                        {!item.ready ? (
                          <span className="bg-hover text-ink-3 rounded-full px-1.5 py-0.5 text-[10.5px]">
                            {t("upgrade.pillSkipped")}
                          </span>
                        ) : (
                          <>
                            <span
                              className={cn(
                                "rounded-full px-1.5 py-0.5 text-[10.5px]",
                                item.indexUpToDate ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"
                              )}
                            >
                              {item.indexUpToDate
                                ? t("upgrade.pillCurrent")
                                : t("upgrade.pillLegacy")}
                            </span>
                            <span
                              className={cn(
                                "rounded-full px-1.5 py-0.5 text-[10.5px]",
                                item.hasCard
                                  ? "bg-ok-soft text-ok"
                                  : "bg-accent-soft text-accent-text"
                              )}
                            >
                              {item.hasCard
                                ? t("upgrade.pillHasCard")
                                : t("upgrade.pillMissingCard")}
                            </span>
                          </>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}
