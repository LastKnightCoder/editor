// 移动端自定义学习 BottomSheet（全自定义控件，零原生 <select>）

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import DeckIcon from "@tau/shared/deck-icon";
import {
  buildCustomStudyQueue,
  buildDeckTree,
  getDeckAncestors,
  getDeckSubtreeIds,
  type CustomStudyOrder,
  type CustomStudyPreset,
  type FlashcardScheduleConfig,
} from "@tau/shared/flashcard-schedule";
import { BottomSheet } from "../../components/BottomSheet";
import { flashcardCount, flashcardTranslator, useFlashcardI18n } from "./i18n";
import type { FlashcardDeck, FlashcardPlanCard } from "./types";

const PRESETS: Array<{
  id: CustomStudyPreset;
  key:
    | "custom.presetCram"
    | "custom.presetRecentWrong"
    | "custom.presetLeech"
    | "custom.presetTag"
    | "custom.presetAhead";
}> = [
  { id: "cram", key: "custom.presetCram" },
  { id: "recent-wrong", key: "custom.presetRecentWrong" },
  { id: "leech", key: "custom.presetLeech" },
  { id: "tag", key: "custom.presetTag" },
  { id: "ahead", key: "custom.presetAhead" },
];

export function CustomStudySheet({
  open,
  initialDeckId,
  decks,
  candidates,
  schedule,
  recentWrongCardIds,
  onStart,
  onClose,
}: {
  open: boolean;
  initialDeckId: number | null;
  decks: FlashcardDeck[];
  candidates: FlashcardPlanCard[];
  schedule: FlashcardScheduleConfig;
  recentWrongCardIds: number[];
  onStart: (launch: { cardIds: number[]; practiceOnly: boolean; title: string }) => void;
  onClose: () => void;
}) {
  useFlashcardI18n();
  const [preset, setPreset] = useState<CustomStudyPreset>("cram");
  const [scopeDeckId, setScopeDeckId] = useState<number | null>(initialDeckId);
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [order, setOrder] = useState<CustomStudyOrder>("weakest");
  const [limit, setLimit] = useState<number>(20);
  const [practiceOnly, setPracticeOnly] = useState(true);

  useEffect(() => {
    if (!open) return;
    setPreset("cram");
    setScopeDeckId(initialDeckId);
    setScopePickerOpen(false);
    setSelectedTags([]);
    setOrder("weakest");
    setLimit(20);
    setPracticeOnly(true);
  }, [open, initialDeckId]);

  const deckChoices = useMemo(
    () =>
      buildDeckTree(decks).map(node => ({
        deck: node.deck,
        path: getDeckAncestors(decks, node.deck.id)
          .map(d => d.name)
          .join(" / "),
      })),
    [decks]
  );

  const scopeLabel = useMemo(() => {
    if (scopeDeckId == null) return flashcardTranslator.t("ui.allDecks");
    const chain = getDeckAncestors(decks, scopeDeckId);
    return chain.length > 0
      ? chain.map(d => d.name).join(" / ")
      : flashcardTranslator.t("ui.allDecks");
  }, [decks, scopeDeckId]);

  const availableTags = useMemo(() => {
    const allowed = scopeDeckId != null ? new Set(getDeckSubtreeIds(decks, scopeDeckId)) : null;
    const set = new Set<string>();
    for (const c of candidates) {
      if (allowed && !allowed.has(c.deckId)) continue;
      for (const t of c.tags ?? []) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [candidates, decks, scopeDeckId]);

  const recentWrongSet = useMemo(() => new Set(recentWrongCardIds), [recentWrongCardIds]);

  const previewIds = useMemo(
    () =>
      buildCustomStudyQueue(
        candidates,
        decks,
        {
          preset,
          deckId: scopeDeckId,
          includeSubdecks: true,
          tags: selectedTags,
          order: order === "random" ? "due" : order,
          limit,
          practiceOnly,
          aheadDays: 3,
        },
        Date.now(),
        schedule,
        recentWrongSet
      ),
    [
      candidates,
      decks,
      preset,
      scopeDeckId,
      selectedTags,
      order,
      limit,
      practiceOnly,
      schedule,
      recentWrongSet,
    ]
  );

  const launch = () => {
    const ids = buildCustomStudyQueue(
      candidates,
      decks,
      {
        preset,
        deckId: scopeDeckId,
        includeSubdecks: true,
        tags: selectedTags,
        order,
        limit,
        practiceOnly,
        aheadDays: 3,
      },
      Date.now(),
      schedule,
      recentWrongSet
    );
    if (!ids.length) return;
    const meta = PRESETS.find(p => p.id === preset);
    const title = meta ? flashcardTranslator.t(meta.key) : flashcardTranslator.t("ui.customStudy");
    onStart({ cardIds: ids, practiceOnly, title });
    onClose();
  };

  return (
    <>
      <BottomSheet open={open} title={flashcardTranslator.t("ui.customStudy")} onClose={onClose}>
        <div className="flex max-h-[78vh] flex-col gap-4 overflow-y-auto px-5 pb-7">
          {/* 5 预设 */}
          <div className="flex flex-wrap gap-2">
            {PRESETS.map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setPreset(item.id);
                  setPracticeOnly(item.id !== "ahead");
                  if (item.id === "ahead") setOrder("due");
                }}
                className={`rounded-full px-3 py-1.5 text-[12.5px] font-extrabold transition-colors ${
                  preset === item.id
                    ? "bg-accent text-ink-inverse"
                    : "bg-page text-ink-2 active:bg-hover"
                }`}
              >
                {flashcardTranslator.t(item.key)}
              </button>
            ))}
          </div>

          {/* 范围（自定义 BottomSheet 选择器） */}
          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
              {flashcardTranslator.t("custom.scope")}
            </div>
            <button
              type="button"
              onClick={() => setScopePickerOpen(true)}
              className="bg-page active:bg-hover flex w-full items-center justify-between rounded-[14px] px-3.5 py-3 text-left"
            >
              <span className="text-ink-1 min-w-0 flex-1 truncate text-[13.5px] font-bold">
                {scopeLabel}
              </span>
              <ChevronRight size={16} className="text-ink-3 flex-none" />
            </button>
          </div>

          {/* 标签 */}
          {availableTags.length > 0 ? (
            <div>
              <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
                {flashcardTranslator.t("custom.tags")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {availableTags.map(tag => {
                  const active = selectedTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() =>
                        setSelectedTags(prev =>
                          prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
                        )
                      }
                      className={`rounded-full px-2.5 py-1 text-[12px] font-bold ${
                        active ? "bg-accent-soft text-accent" : "bg-page text-ink-2"
                      }`}
                    >
                      #{tag}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* 排序与数量 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
                {flashcardTranslator.t("custom.order")}
              </div>
              <div className="bg-page grid grid-cols-3 gap-1 rounded-[12px] p-1">
                {(
                  [
                    ["weakest", "custom.orderWeakest"],
                    ["random", "custom.orderRandom"],
                    ["due", "custom.orderDue"],
                  ] as const
                ).map(([val, key]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setOrder(val)}
                    className={`rounded-[8px] py-1.5 text-[11px] font-extrabold ${
                      order === val ? "bg-surface text-accent shadow-card" : "text-ink-2"
                    }`}
                  >
                    {flashcardTranslator.t(key)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
                {flashcardTranslator.t("custom.limit")}
              </div>
              <div className="bg-page grid grid-cols-3 gap-1 rounded-[12px] p-1">
                {([20, 50, 0] as const).map(n => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setLimit(n)}
                    className={`rounded-[8px] py-1.5 text-[11px] font-extrabold tabular-nums ${
                      limit === n ? "bg-surface text-accent shadow-card" : "text-ink-2"
                    }`}
                  >
                    {n === 0 ? flashcardTranslator.t("custom.limitAll") : n}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 练习模式开关 */}
          <label className="bg-page flex items-start justify-between gap-3 rounded-[14px] px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-ink-1 text-[13px] font-extrabold">
                {flashcardTranslator.t("custom.practiceOnly")}
              </div>
              <div className="text-ink-3 mt-0.5 text-[11px] font-semibold">
                {flashcardTranslator.t("custom.practiceOnlyHint")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={practiceOnly}
              onChange={event => setPracticeOnly(event.target.checked)}
              className="mt-1 h-4 w-4 flex-none accent-[var(--tau-accent)]"
            />
          </label>

          <button
            type="button"
            disabled={previewIds.length === 0}
            onClick={launch}
            className="shadow-lift text-ink-inverse rounded-[17px] py-[14px] text-[15px] font-extrabold disabled:opacity-40"
            style={{ background: "var(--tau-accent)" }}
          >
            {previewIds.length === 0
              ? flashcardCount("custom.matched", 0)
              : practiceOnly
                ? flashcardTranslator.t("custom.startPractice", { amount: previewIds.length })
                : flashcardTranslator.t("custom.startScheduled", { amount: previewIds.length })}
          </button>
        </div>
      </BottomSheet>

      <BottomSheet
        open={scopePickerOpen}
        title={flashcardTranslator.t("custom.scope")}
        onClose={() => setScopePickerOpen(false)}
      >
        <div className="flex max-h-[60vh] flex-col gap-1.5 overflow-y-auto px-5 pb-7">
          <button
            type="button"
            onClick={() => {
              setScopeDeckId(null);
              setSelectedTags([]);
              setScopePickerOpen(false);
            }}
            className={`flex items-center justify-between rounded-[14px] px-3.5 py-3 text-left text-[14px] font-bold ${
              scopeDeckId === null ? "bg-accent-soft text-accent" : "bg-page text-ink-1"
            }`}
          >
            <span>{flashcardTranslator.t("ui.allDecks")}</span>
            {scopeDeckId === null ? <Check size={16} /> : null}
          </button>
          {deckChoices.map(item => (
            <button
              key={item.deck.id}
              type="button"
              onClick={() => {
                setScopeDeckId(item.deck.id);
                setSelectedTags([]);
                setScopePickerOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-[14px] px-3.5 py-3 text-left text-[14px] font-bold ${
                scopeDeckId === item.deck.id ? "bg-accent-soft text-accent" : "bg-page text-ink-1"
              }`}
            >
              <DeckIcon emoji={item.deck.emoji} className="size-4 flex-none" />
              <span className="min-w-0 flex-1 truncate">{item.path}</span>
              {scopeDeckId === item.deck.id ? <Check size={16} className="flex-none" /> : null}
            </button>
          ))}
        </div>
      </BottomSheet>
    </>
  );
}
