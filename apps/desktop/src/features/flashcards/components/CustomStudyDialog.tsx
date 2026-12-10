/**
 * 自定义学习 / 临时刷题 Dialog：
 * 5 种快捷预设（全量冲刺 / 近 7 天错题 / 易忘卡专攻 / 按标签 / 提前预习 3 天）+
 * 卡组范围（@tau/ui Select）+ 标签过滤 + 排序 + 数量 + 模式（默认「仅练习，不改排期」）。
 */

import { useEffect, useMemo, useState } from "react";
import {
  buildCustomStudyQueue,
  getDeckSubtreeIds,
  type CustomStudyOrder,
  type CustomStudyPreset,
  type FlashcardScheduleConfig,
} from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardDeck } from "@/types";
import {
  Button,
  Dialog,
  DialogBody,
  Segmented,
  Select,
  Switch,
  cn,
  type SelectOption,
} from "@tau/ui";
import { CalendarClock, Flame, Layers, Play, Shuffle, Sparkles, Tag } from "lucide-react";
import { flattenDeckTree } from "../deckTree";
import { flashcardsCount, flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import { DeckMark } from "./FlashcardBits";

export interface CustomStudyLaunch {
  queue: number[];
  mode: "practice" | "scheduled";
  scopeId: number | null;
  title: string;
}

const ALL_DECKS_VALUE = "__all__";

const PRESETS: Array<{
  id: CustomStudyPreset;
  labelKey:
    | "custom.presetCram"
    | "custom.presetRecentWrong"
    | "custom.presetLeech"
    | "custom.presetTag"
    | "custom.presetAhead";
  icon: typeof Sparkles;
}> = [
  { id: "cram", labelKey: "custom.presetCram", icon: Sparkles },
  { id: "recent-wrong", labelKey: "custom.presetRecentWrong", icon: Shuffle },
  { id: "leech", labelKey: "custom.presetLeech", icon: Flame },
  { id: "tag", labelKey: "custom.presetTag", icon: Tag },
  { id: "ahead", labelKey: "custom.presetAhead", icon: CalendarClock },
];

export function CustomStudyDialog({
  open,
  initialDeckId,
  initialPreset = "cram",
  decks,
  cards,
  schedule,
  recentWrongCardIds,
  now,
  onStart,
  onClose,
}: {
  open: boolean;
  initialDeckId: number | null;
  initialPreset?: CustomStudyPreset;
  decks: FlashcardDeck[];
  cards: Flashcard[];
  schedule: FlashcardScheduleConfig;
  recentWrongCardIds: number[];
  now: number;
  onStart(launch: CustomStudyLaunch): void;
  onClose(): void;
}) {
  useFlashcardsI18n();
  const [preset, setPreset] = useState<CustomStudyPreset>(initialPreset);
  const [scopeDeckId, setScopeDeckId] = useState<number | null>(initialDeckId);
  const [includeSubDecks, setIncludeSubDecks] = useState(true);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [order, setOrder] = useState<CustomStudyOrder>("weakest");
  const [limit, setLimit] = useState<"20" | "50" | "all">("20");
  const [practiceOnly, setPracticeOnly] = useState(true);

  useEffect(() => {
    if (!open) return;
    setPreset(initialPreset);
    setScopeDeckId(initialDeckId);
    setIncludeSubDecks(true);
    setSelectedTags([]);
    setOrder(initialPreset === "ahead" ? "due" : "weakest");
    setLimit("20");
    setPracticeOnly(initialPreset !== "ahead");
  }, [open, initialDeckId, initialPreset]);

  const deckOptions = useMemo<SelectOption<string>[]>(() => {
    const items: SelectOption<string>[] = [
      {
        value: ALL_DECKS_VALUE,
        searchText: flashcardsTranslator.t("ui.allDecks"),
        label: (
          <span className="flex items-center gap-2">
            <Layers size={13} className="text-ink-3" />
            <span>{flashcardsTranslator.t("ui.allDecks")}</span>
          </span>
        ),
      },
    ];
    for (const item of flattenDeckTree(decks)) {
      items.push({
        value: String(item.deck.id),
        searchText: item.path,
        label: (
          <span className="flex min-w-0 items-center gap-2">
            <DeckMark deck={item.deck} size="xs" />
            <span className="truncate">{item.path}</span>
          </span>
        ),
      });
    }
    return items;
  }, [decks]);

  const scopeDeckIds = useMemo(() => {
    if (scopeDeckId == null) return undefined;
    return includeSubDecks ? getDeckSubtreeIds(decks, scopeDeckId) : [scopeDeckId];
  }, [scopeDeckId, includeSubDecks, decks]);

  const hasSubDecks = useMemo(
    () => scopeDeckId != null && getDeckSubtreeIds(decks, scopeDeckId).length > 1,
    [scopeDeckId, decks]
  );

  const availableTags = useMemo(() => {
    const allowed = scopeDeckIds ? new Set(scopeDeckIds) : null;
    const set = new Set<string>();
    for (const c of cards) {
      if (allowed && !allowed.has(c.deckId)) continue;
      for (const t of c.tags) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [cards, scopeDeckIds]);

  const recentWrongSet = useMemo(() => new Set(recentWrongCardIds), [recentWrongCardIds]);

  const previewQueue = useMemo(
    () =>
      buildCustomStudyQueue(
        cards,
        decks,
        {
          preset,
          deckId: scopeDeckId,
          includeSubdecks: includeSubDecks,
          tags: selectedTags,
          aheadDays: 3,
          order: order === "random" ? "due" : order,
          limit: limit === "all" ? 0 : Number(limit),
          practiceOnly,
        },
        now,
        schedule,
        recentWrongSet
      ),
    [
      cards,
      decks,
      preset,
      scopeDeckId,
      includeSubDecks,
      selectedTags,
      schedule,
      order,
      limit,
      practiceOnly,
      recentWrongSet,
      now,
    ]
  );

  const toggleTag = (tag: string) => {
    setSelectedTags(prev => (prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]));
  };

  const launch = () => {
    const queue = buildCustomStudyQueue(
      cards,
      decks,
      {
        preset,
        deckId: scopeDeckId,
        includeSubdecks: includeSubDecks,
        tags: selectedTags,
        aheadDays: 3,
        order,
        limit: limit === "all" ? 0 : Number(limit),
        practiceOnly,
      },
      Date.now(),
      schedule,
      recentWrongSet
    );
    if (!queue.length) return;
    const presetMeta = PRESETS.find(p => p.id === preset);
    const title = presetMeta
      ? flashcardsTranslator.t(presetMeta.labelKey)
      : flashcardsTranslator.t("ui.customStudy");
    onStart({
      queue,
      mode: practiceOnly ? "practice" : "scheduled",
      scopeId: scopeDeckId,
      title,
    });
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={flashcardsTranslator.t("ui.customStudy")}
      subtitle={flashcardsTranslator.t("custom.subtitle")}
      icon={<Sparkles />}
      width={560}
      footer={
        <>
          <span className="text-ink-2 mr-auto text-[12px] tabular-nums">
            {previewQueue.length > 0
              ? flashcardsCount("custom.matched", previewQueue.length)
              : flashcardsTranslator.t("custom.noMatch")}
          </span>
          <Button variant="secondary" onClick={onClose}>
            {flashcardsTranslator.t("ui.cancel")}
          </Button>
          <Button
            variant="primary"
            icon={Play}
            disabled={previewQueue.length === 0}
            onClick={launch}
          >
            {practiceOnly
              ? flashcardsTranslator.t("custom.startPractice", { amount: previewQueue.length })
              : flashcardsTranslator.t("custom.startScheduled", { amount: previewQueue.length })}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-4">
          {/* 5 种快捷预设 */}
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map(item => {
              const Icon = item.icon;
              const active = preset === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setPreset(item.id);
                    setPracticeOnly(item.id !== "ahead");
                    if (item.id === "ahead") setOrder("due");
                    else if (item.id === "leech" || item.id === "recent-wrong") setOrder("weakest");
                  }}
                  className={cn(
                    "ease-tau-out inline-flex h-8 items-center gap-1.5 rounded-[9px] border px-2.5 text-[12.5px] font-medium transition-colors",
                    active
                      ? "border-accent bg-accent-soft text-accent-text"
                      : "border-line-1 bg-page text-ink-2 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <Icon size={13} strokeWidth={1.75} />
                  {flashcardsTranslator.t(item.labelKey)}
                </button>
              );
            })}
          </div>

          {/* 卡组范围（@tau/ui Select） */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-ink-2 text-[12px] font-medium">
                {flashcardsTranslator.t("custom.scope")}
              </span>
              {hasSubDecks && (
                <Switch
                  size="sm"
                  checked={includeSubDecks}
                  onCheckedChange={setIncludeSubDecks}
                  label={flashcardsTranslator.t("custom.includeSubDecks")}
                />
              )}
            </div>
            <Select
              size="sm"
              searchable={deckOptions.length > 6}
              options={deckOptions}
              value={scopeDeckId == null ? ALL_DECKS_VALUE : String(scopeDeckId)}
              onValueChange={val => {
                setScopeDeckId(val === ALL_DECKS_VALUE ? null : Number(val));
                setSelectedTags([]);
              }}
              className="w-full"
            />
          </div>

          {/* 标签过滤 */}
          {availableTags.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-ink-2 text-[12px] font-medium">
                {flashcardsTranslator.t("custom.tags")}
              </span>
              <div className="flex max-h-[84px] flex-wrap gap-1.5 overflow-y-auto">
                {availableTags.map(tag => {
                  const active = selectedTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(tag)}
                      className={cn(
                        "ease-tau-out rounded-[7px] border px-2 py-0.5 text-[12px] transition-colors",
                        active
                          ? "border-accent bg-selected text-accent-text font-medium"
                          : "border-line-1 bg-page text-ink-2 hover:bg-hover"
                      )}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 顺序与数量 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-ink-2 text-[12px] font-medium">
                {flashcardsTranslator.t("custom.order")}
              </span>
              <Segmented
                size="sm"
                label={flashcardsTranslator.t("custom.order")}
                value={order}
                onValueChange={(v: CustomStudyOrder) => setOrder(v)}
              >
                <Segmented.Item
                  value="weakest"
                  label={flashcardsTranslator.t("custom.orderLapses")}
                />
                <Segmented.Item
                  value="random"
                  label={flashcardsTranslator.t("custom.orderRandom")}
                />
                <Segmented.Item value="due" label={flashcardsTranslator.t("custom.orderDue")} />
              </Segmented>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-ink-2 text-[12px] font-medium">
                {flashcardsTranslator.t("custom.limit")}
              </span>
              <Segmented
                size="sm"
                label={flashcardsTranslator.t("custom.limit")}
                value={limit}
                onValueChange={(v: "20" | "50" | "all") => setLimit(v)}
              >
                <Segmented.Item value="20" label="20" />
                <Segmented.Item value="50" label="50" />
                <Segmented.Item value="all" label={flashcardsTranslator.t("custom.limitAll")} />
              </Segmented>
            </div>
          </div>

          {/* 排期模式：默认练习不改排期 */}
          <div className="flex flex-col gap-1.5">
            <span className="text-ink-2 text-[12px] font-medium">
              {flashcardsTranslator.t("custom.mode")}
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setPracticeOnly(true)}
                className={cn(
                  "ease-tau-out flex flex-col gap-1 rounded-[10px] border p-2.5 text-left transition-colors",
                  practiceOnly
                    ? "border-accent bg-accent-soft/60"
                    : "border-line-1 bg-page hover:bg-hover"
                )}
              >
                <span
                  className={cn(
                    "text-[12.5px] font-semibold",
                    practiceOnly ? "text-accent-text" : "text-ink-1"
                  )}
                >
                  {flashcardsTranslator.t("custom.modePractice")}
                </span>
                <span className="text-ink-3 text-[11px] leading-[1.45]">
                  {flashcardsTranslator.t("custom.modePracticeHint")}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setPracticeOnly(false)}
                className={cn(
                  "ease-tau-out flex flex-col gap-1 rounded-[10px] border p-2.5 text-left transition-colors",
                  !practiceOnly
                    ? "border-accent bg-accent-soft/60"
                    : "border-line-1 bg-page hover:bg-hover"
                )}
              >
                <span
                  className={cn(
                    "text-[12.5px] font-semibold",
                    !practiceOnly ? "text-accent-text" : "text-ink-1"
                  )}
                >
                  {flashcardsTranslator.t("custom.modeScheduled")}
                </span>
                <span className="text-ink-3 text-[11px] leading-[1.45]">
                  {flashcardsTranslator.t("custom.modeScheduledHint")}
                </span>
              </button>
            </div>
          </div>
        </div>
      </DialogBody>
    </Dialog>
  );
}
