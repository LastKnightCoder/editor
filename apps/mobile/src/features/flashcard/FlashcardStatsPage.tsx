// 复习统计页：概览 + 真实保留率（7/30/全部，幼年 vs 成熟 + 目标差值）+ 未来到期负荷（7/30/90天）+ 易忘卡诊断（含一键专攻）+ 复习热力图 + 近 7 天趋势 + 评分分布。

import { weekday } from "./format";
import { flashcardTranslator, flashcardDisplayContext, useFlashcardI18n } from "./i18n";
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Flame, Sparkles } from "lucide-react";
import {
  MIN_RETENTION_SAMPLE,
  buildDueForecast,
  type RetentionBucket,
} from "@tau/shared/flashcard-analytics";
import {
  DEFAULT_FLASHCARD_SCHEDULE,
  extractCardSrs,
  getLeechCardIds,
  isCardBuried,
} from "@tau/shared/flashcard-schedule";
import { PageHeader } from "../../components/PageHeader";
import { useEdgeFade } from "../../hooks/useScrollState";
import { clampText, richTextPlainText } from "../../utils/richTextText";
import * as tauri from "../../services/tauri";
import { registerCustomReviewSession } from "./customStudyStore";
import {
  todayReviewedCount,
  totalDueOf,
  useFlashcardDecks,
  useFlashcardPlanCandidates,
  useFlashcardRetentionStats,
  useFlashcardReviewStats,
  useFlashcardSchedule,
} from "./queries";
import { ReviewHeatmap } from "./ReviewHeatmap";
import { REVIEW_RATINGS } from "./constants";
import type { FlashcardReviewRating } from "./types";

const STATS_DAYS = 52 * 7;

type FlashcardStatsPageProps = {
  onBack: () => void;
  onOpenReview: () => void;
  onOpenCustomReview?: (sessionId: string) => void;
  onEditCard?: (deckId: number, cardId: number) => void;
  onAiDiagnose?: (summary: { retentionPct: number | null; leechCount: number }) => void;
};

export function FlashcardStatsPage({
  onBack,
  onOpenReview,
  onOpenCustomReview,
  onEditCard,
  onAiDiagnose,
}: FlashcardStatsPageProps) {
  useFlashcardI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(scrollRef);
  const statsQuery = useFlashcardReviewStats(STATS_DAYS);
  const decksQuery = useFlashcardDecks();
  const scheduleQuery = useFlashcardSchedule();
  const retentionQuery = useFlashcardRetentionStats();
  const candidatesQuery = useFlashcardPlanCandidates(true);
  const schedule = scheduleQuery.data ?? DEFAULT_FLASHCARD_SCHEDULE;
  const [retWindow, setRetWindow] = useState<"7d" | "30d" | "all">("30d");
  const [forecastDays, setForecastDays] = useState<7 | 30 | 90>(7);

  const allStats = useMemo(() => statsQuery.data ?? [], [statsQuery.data]);
  const stats = useMemo(() => allStats.slice(-7), [allStats]);
  const maxCount = Math.max(1, ...stats.map(day => day.count));
  const weekTotal = stats.reduce((sum, day) => sum + day.count, 0);
  const distribution = useMemo(() => {
    const result = { easy: 0, normal: 0, struggle: 0, hard: 0 } as Record<
      FlashcardReviewRating,
      number
    >;
    for (const day of stats) {
      for (const item of REVIEW_RATINGS) result[item.value] += day[item.value];
    }
    return result;
  }, [stats]);
  const dueToday = totalDueOf(decksQuery.data ?? []);

  const leechCandidates = useMemo(() => {
    const ids = new Set(
      getLeechCardIds(candidatesQuery.data ?? [], decksQuery.data ?? [], schedule)
    );
    return (candidatesQuery.data ?? [])
      .filter(c => ids.has(c.id))
      .sort((a, b) => extractCardSrs(b.data).lapses - extractCardSrs(a.data).lapses);
  }, [candidatesQuery.data, decksQuery.data, schedule]);
  const drillableIds = leechCandidates
    .filter(card => card.status !== "suspended" && !isCardBuried(card, Date.now()))
    .slice(0, 30)
    .map(card => card.id);

  const topLeechIds = useMemo(() => leechCandidates.slice(0, 5).map(c => c.id), [leechCandidates]);
  const topLeechesQuery = useQuery({
    queryKey: ["flashcard", "leeches", topLeechIds.join(",")],
    queryFn: () => tauri.flashcardGetCards(topLeechIds),
    enabled: topLeechIds.length > 0,
    staleTime: 30_000,
  });
  const topLeechCards = useMemo(() => {
    const byId = new Map((topLeechesQuery.data ?? []).map(c => [c.id, c]));
    return topLeechIds
      .map(id => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
  }, [topLeechesQuery.data, topLeechIds]);

  const forecastBuckets = useMemo(
    () =>
      buildDueForecast(
        candidatesQuery.data ?? [],
        Date.now(),
        forecastDays,
        schedule.dayCutoffHour
      ),
    [candidatesQuery.data, forecastDays, schedule.dayCutoffHour]
  );
  const forecastMax = Math.max(1, ...forecastBuckets);
  const forecastTotal = forecastBuckets.reduce((sum, n) => sum + n, 0);
  const forecastAvg = (forecastTotal / Math.max(1, forecastBuckets.length)).toFixed(1);
  const forecastPeak = Math.max(0, ...forecastBuckets);

  const currentRetention = retentionQuery.data?.[retWindow];
  const targetPct = Math.round(schedule.desiredRetention * 100);
  const headlineRate =
    currentRetention &&
    currentRetention.mature.total >= MIN_RETENTION_SAMPLE &&
    currentRetention.mature.rate != null
      ? currentRetention.mature.rate
      : (currentRetention?.total.rate ?? null);
  const retentionDelta = headlineRate != null ? headlineRate - targetPct : null;

  return (
    <div className="mobile-kb-screen bg-page flex h-full flex-col">
      <PageHeader title={flashcardTranslator.t("ui.reviewStatistics")} onBack={onBack} />
      <div ref={scrollRef} className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto">
        <div className="flex flex-col gap-3.5 px-5 pt-2 pb-6">
          {/* 概览 */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="bg-surface shadow-card rounded-[20px] p-4">
              <div className="text-accent text-[19px] font-extrabold">
                {todayReviewedCount(allStats)}
              </div>
              <div className="text-ink-2 mt-0.5 text-[11px] font-bold">
                {flashcardTranslator.t("ui.reviewedToday")}
              </div>
            </div>
            <div className="bg-surface shadow-card rounded-[20px] p-4">
              <div className="text-ink-1 text-[19px] font-extrabold">{weekTotal}</div>
              <div className="text-ink-2 mt-0.5 text-[11px] font-bold">
                {flashcardTranslator.t("ui.totalOver7Days")}
              </div>
            </div>
          </div>

          {/* 真实保留率 */}
          <div className="bg-surface shadow-card rounded-[20px] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <div className="text-ink-2 text-[12.5px] font-extrabold">
                  {flashcardTranslator.t("retention.title")}
                </div>
                <div className="text-ink-3 text-[11px] font-semibold">
                  {flashcardTranslator.t("retention.target", { percent: targetPct })}
                </div>
              </div>
              <div className="bg-page flex gap-1 rounded-[10px] p-0.5">
                {(
                  [
                    ["7d", "retention.d7"],
                    ["30d", "retention.d30"],
                    ["all", "retention.all"],
                  ] as const
                ).map(([key, msg]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRetWindow(key)}
                    className={`rounded-[8px] px-2.5 py-1 text-[11px] font-extrabold ${
                      retWindow === key ? "bg-surface text-accent shadow-card" : "text-ink-2"
                    }`}
                  >
                    {flashcardTranslator.t(msg)}
                  </button>
                ))}
              </div>
            </div>
            {!currentRetention || currentRetention.total.total < MIN_RETENTION_SAMPLE ? (
              <div className="text-ink-3 text-[12px] font-semibold">
                {flashcardTranslator.t("retention.insufficient")}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-ink-1 text-[24px] font-extrabold tabular-nums">
                      {headlineRate != null ? `${headlineRate}%` : "—"}
                    </span>
                    {retentionDelta != null ? (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-extrabold tabular-nums ${
                          retentionDelta >= -2 ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"
                        }`}
                      >
                        {retentionDelta === 0
                          ? flashcardTranslator.t("retention.deltaOnTarget")
                          : retentionDelta > 0
                            ? flashcardTranslator.t("retention.deltaAbove", {
                                diff: retentionDelta,
                              })
                            : flashcardTranslator.t("retention.deltaBelow", {
                                diff: Math.abs(retentionDelta),
                              })}
                      </span>
                    ) : null}
                  </div>
                  <span className="text-ink-3 text-[11.5px] font-bold tabular-nums">
                    {currentRetention.total.pass} / {currentRetention.total.total}
                  </span>
                </div>
                <MobileRetentionRow
                  label={flashcardTranslator.t("retention.young")}
                  bucket={currentRetention.young}
                  targetPct={targetPct}
                />
                <MobileRetentionRow
                  label={flashcardTranslator.t("retention.mature")}
                  bucket={currentRetention.mature}
                  targetPct={targetPct}
                />
                <div className="text-ink-3 text-[10.5px] leading-[1.45] font-semibold">
                  {flashcardTranslator.t("retention.footnote")}
                </div>
              </div>
            )}
          </div>

          {/* 未来到期负荷（7/30/90 天） */}
          <div className="bg-surface shadow-card rounded-[20px] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <div className="text-ink-2 text-[12.5px] font-extrabold">
                  {flashcardTranslator.t("forecast.title")}
                </div>
                <div className="text-ink-3 text-[11px] font-semibold tabular-nums">
                  {flashcardTranslator.t("forecast.summary", {
                    avg: forecastAvg,
                    peak: forecastPeak,
                  })}
                </div>
              </div>
              <div className="bg-page flex gap-1 rounded-[10px] p-0.5">
                {(
                  [
                    [7, "forecast.days7"],
                    [30, "forecast.days30"],
                    [90, "forecast.days90"],
                  ] as const
                ).map(([days, msg]) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => setForecastDays(days)}
                    className={`rounded-[8px] px-2.5 py-1 text-[11px] font-extrabold ${
                      forecastDays === days ? "bg-surface text-accent shadow-card" : "text-ink-2"
                    }`}
                  >
                    {flashcardTranslator.t(msg)}
                  </button>
                ))}
              </div>
            </div>
            <div className={`flex h-24 items-end ${forecastDays === 7 ? "gap-2.5" : "gap-[2px]"}`}>
              {forecastBuckets.map((count, i) => (
                <div
                  key={i}
                  className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                >
                  {forecastDays === 7 ? (
                    <span className="text-ink-2 text-[10px] font-extrabold tabular-nums">
                      {count || ""}
                    </span>
                  ) : null}
                  <div
                    className="w-full rounded-t-[4px]"
                    style={{
                      height: `${Math.max(3, (count / forecastMax) * (forecastDays === 7 ? 64 : 84))}px`,
                      background:
                        i === 0
                          ? "var(--tau-accent)"
                          : count > 0
                            ? "var(--tau-accent-soft)"
                            : "var(--tau-bg-page)",
                    }}
                  />
                  {forecastDays === 7 ? (
                    <span
                      className={`text-[10px] font-bold ${i === 0 ? "text-accent" : "text-ink-3"}`}
                    >
                      {weekday(
                        new Date(Date.now() + i * 86_400_000),
                        flashcardDisplayContext().locale,
                        "narrow"
                      )}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>

          {/* 易忘卡诊断（水蛭） */}
          {schedule.leechThreshold > 0 || leechCandidates.length > 0 ? (
            <div className="bg-surface shadow-card rounded-[20px] p-4">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="text-ink-2 flex items-center gap-1.5 text-[12.5px] font-extrabold">
                  <Flame size={14} className="text-danger" />
                  {flashcardTranslator.t("leech.diagnosisTitle")}
                </span>
                {leechCandidates.length > 0 ? (
                  <span className="bg-danger-soft text-danger rounded-full px-2 py-0.5 text-[11px] font-extrabold tabular-nums">
                    {leechCandidates.length}
                  </span>
                ) : null}
              </div>
              {leechCandidates.length === 0 ? (
                <div className="text-ink-3 text-[12px] font-semibold">
                  {flashcardTranslator.t("leech.noneFound")}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {topLeechCards.map(card => {
                    const lapses = extractCardSrs(card.data).lapses;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => onEditCard?.(card.deckId, card.id)}
                        className="bg-page active:bg-hover flex items-center gap-2 rounded-[13px] px-3 py-2.5 text-left"
                      >
                        <span className="text-ink-1 min-w-0 flex-1 truncate text-[12.5px] font-bold">
                          {clampText(richTextPlainText(card.prompt), 48) ||
                            flashcardTranslator.t("ui.blankCard")}
                        </span>
                        <span className="text-danger flex-none text-[11.5px] font-extrabold tabular-nums">
                          {lapses}×
                        </span>
                      </button>
                    );
                  })}
                  <div className="mt-1 flex items-center gap-2">
                    {onAiDiagnose ? (
                      <button
                        type="button"
                        onClick={() =>
                          onAiDiagnose({
                            retentionPct: headlineRate,
                            leechCount: leechCandidates.length,
                          })
                        }
                        className="bg-accent text-ink-inverse flex flex-1 items-center justify-center gap-1.5 rounded-[14px] py-2.5 text-[13px] font-extrabold active:scale-[0.98]"
                      >
                        <Sparkles size={14} />
                        {flashcardTranslator.t("diagnosis.button")}
                      </button>
                    ) : null}
                    {onOpenCustomReview && drillableIds.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const sid = registerCustomReviewSession({
                            cardIds: drillableIds,
                            practiceOnly: true,
                            title: flashcardTranslator.t("custom.presetLeech"),
                          });
                          onOpenCustomReview(sid);
                        }}
                        className="border-line-1 bg-surface text-ink-1 flex flex-none items-center justify-center gap-1.5 rounded-[14px] border px-3.5 py-2.5 text-[13px] font-extrabold active:scale-[0.98]"
                      >
                        {flashcardTranslator.t("leech.drillButton", {
                          amount: drillableIds.length,
                        })}
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* 复习热力图 */}
          {statsQuery.isLoading ? (
            <div className="bg-surface shadow-card rounded-[20px] p-4">
              <div className="text-ink-3 py-6 text-center text-[13px] font-semibold">
                {flashcardTranslator.t("ui.loading")}
              </div>
            </div>
          ) : statsQuery.isError ? (
            <div className="bg-surface shadow-card rounded-[20px] p-4">
              <div className="text-danger py-6 text-center text-[13px] font-semibold">
                {flashcardTranslator.t("ui.couldNotLoad")}
                <button
                  type="button"
                  onClick={() => void statsQuery.refetch()}
                  className="text-accent ml-2 font-extrabold"
                >
                  {flashcardTranslator.t("ui.retry")}
                </button>
              </div>
            </div>
          ) : (
            <ReviewHeatmap stats={allStats} dueToday={dueToday} onOpenReview={onOpenReview} />
          )}

          {/* 7 天趋势 */}
          <div className="bg-surface shadow-card rounded-[20px] p-4">
            <div className="text-ink-2 mb-3 text-[12.5px] font-extrabold">
              {flashcardTranslator.t("ui.last7Days")}
            </div>
            <div className="flex h-36 items-end gap-2.5">
              {stats.map(day => {
                const date = new Date(day.dayStart);
                const isToday = day === stats[stats.length - 1];
                return (
                  <div key={day.dayStart} className="flex flex-1 flex-col items-center gap-1.5">
                    <span className="text-ink-2 text-[10.5px] font-extrabold">
                      {day.count || ""}
                    </span>
                    <div
                      className="w-full rounded-t-[8px] transition-[height]"
                      style={{
                        height: `${Math.max(4, (day.count / maxCount) * 96)}px`,
                        background: isToday ? "var(--tau-accent)" : "var(--tau-accent-soft)",
                      }}
                    />
                    <span
                      className={`text-[10.5px] font-bold ${isToday ? "text-accent" : "text-ink-3"}`}
                    >
                      {weekday(date, flashcardDisplayContext().locale, "narrow")}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 评分分布 */}
          <div className="bg-surface shadow-card rounded-[20px] p-4">
            <div className="text-ink-2 mb-3 text-[12.5px] font-extrabold">
              {flashcardTranslator.t("ui.ratingDistributionOver7Days")}
            </div>
            <div className="flex flex-col gap-2.5">
              {REVIEW_RATINGS.slice()
                .reverse()
                .map(item => {
                  const count = distribution[item.value];
                  const percent = weekTotal > 0 ? Math.round((count / weekTotal) * 100) : 0;
                  return (
                    <div key={item.value} className="flex items-center gap-3">
                      <span
                        className="w-9 flex-none text-[12px] font-extrabold"
                        style={{ color: item.color }}
                      >
                        {flashcardTranslator.t(item.message)}
                      </span>
                      <div className="bg-page h-[14px] flex-1 overflow-hidden rounded-full">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${percent}%`, background: item.color, opacity: 0.85 }}
                        />
                      </div>
                      <span className="text-ink-2 w-14 flex-none text-right text-[11.5px] font-bold">
                        {count} · {percent}%
                      </span>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MobileRetentionRow({
  label,
  bucket,
  targetPct,
}: {
  label: string;
  bucket: RetentionBucket;
  targetPct: number;
}) {
  const pct = bucket.rate ?? 0;
  const low = bucket.rate != null && bucket.rate < targetPct - 5;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="text-ink-2 font-bold">{label}</span>
        <span className="text-ink-2 font-bold tabular-nums">
          <b style={{ color: low ? "var(--tau-warn)" : "var(--tau-ink-1)" }}>
            {bucket.rate != null ? `${bucket.rate}%` : "—"}
          </b>
          <span className="text-ink-3 ml-1">
            ({bucket.pass}/{bucket.total})
          </span>
        </span>
      </div>
      <div className="bg-page relative h-2 overflow-hidden rounded-full">
        {bucket.rate != null ? (
          <div
            className="h-full rounded-full"
            style={{
              width: `${Math.min(100, Math.max(0, pct))}%`,
              background: low ? "var(--tau-warn)" : "var(--tau-ok)",
            }}
          />
        ) : null}
        <div
          className="bg-ink-1/40 absolute inset-y-0 w-[1.5px]"
          style={{ left: `${Math.min(99, Math.max(1, targetPct))}%` }}
        />
      </div>
    </div>
  );
}
