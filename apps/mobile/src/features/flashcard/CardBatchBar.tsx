import {
  DEFAULT_FLASHCARD_SCHEDULE,
  buildDeckTree,
  cardSuspensionPatch,
  getDeckAncestors,
  resolveDeckSchedule,
  studyDayBounds,
} from "@tau/shared/flashcard-schedule";
// 卡片批量操作条（纸面浮条样式）：
// 移动卡组 / 今日搁置 / 手动改期 / 暂停恢复 / 改难度 / 删除。

import { flashcardTranslator, flashcardCount, useFlashcardI18n } from "./i18n";
import { useMemo, useState } from "react";
import {
  ArrowLeftRight,
  CalendarClock,
  EyeOff,
  Pause,
  Play,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import DeckIcon from "@tau/shared/deck-icon";
import { BottomSheet } from "../../components/BottomSheet";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { toast } from "../../components/toast";
import * as tauri from "../../services/tauri";
import { invalidateFlashcardQueries, useFlashcardDecks, useFlashcardSchedule } from "./queries";
import { FLASHCARD_DIFFICULTY_MESSAGE } from "./constants";
import { RescheduleSheet } from "./RescheduleSheet";
import type { Flashcard, FlashcardDifficulty } from "./types";

type CardBatchBarProps = {
  open: boolean;
  /** 当前卡组（目标卡组列表中排除） */
  deckId: number;
  selectedIds: ReadonlySet<number>;
  selectedCards?: readonly Flashcard[];
  /** 任一批量操作完成（已 invalidate 与 toast），父级退出多选态 */
  onFinished: () => void;
};

export function CardBatchBar({
  open,
  deckId,
  selectedIds,
  selectedCards = [],
  onFinished,
}: CardBatchBarProps) {
  useFlashcardI18n();
  const decksQuery = useFlashcardDecks();
  const scheduleQuery = useFlashcardSchedule();
  const globalSchedule = scheduleQuery.data ?? DEFAULT_FLASHCARD_SCHEDULE;
  const decksById = useMemo(
    () => new Map((decksQuery.data ?? []).map(d => [d.id, d])),
    [decksQuery.data]
  );
  const [sheet, setSheet] = useState<"move" | "level" | null>(null);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const count = selectedIds.size;
  const allSuspended =
    selectedCards.length > 0 && selectedCards.every(card => card.status === "suspended");
  const cardsById = new Map(selectedCards.map(card => [card.id, card]));
  const moveTargets = useMemo(() => {
    const all = decksQuery.data ?? [];
    return buildDeckTree(all)
      .filter(node => node.deck.id !== deckId)
      .map(node => ({
        deck: node.deck,
        path: getDeckAncestors(all, node.deck.id)
          .map(d => d.name)
          .join(" / "),
      }));
  }, [decksQuery.data, deckId]);

  const runBatch = async (
    action: "move" | "level" | "delete" | "suspend" | "resume" | "bury",
    task: (id: number) => Promise<unknown>
  ) => {
    setBusy(true);
    const failed: number[] = [];
    try {
      // 逐张执行但不在单张失败时中断：重试时已成功的卡会报「不存在」再次卡住，剩余的永远处理不完
      for (const id of selectedIds) {
        try {
          await task(id);
        } catch {
          failed.push(id);
        }
      }
      invalidateFlashcardQueries();
      if (failed.length === 0) {
        toast({ type: "success", text: flashcardCount(`batch.${action}Success`, count) });
      } else {
        toast({
          type: "warning",
          text: flashcardTranslator.t(`batch.${action}Partial`, {
            success: count - failed.length,
            failed: failed.length,
          }),
        });
      }
      onFinished();
    } finally {
      setBusy(false);
    }
  };

  const runBatchBury = async () => {
    if (busy || selectedIds.size === 0) return;
    setBusy(true);
    const buried: Array<{ cardId: number; previousBuriedUntil: number | null }> = [];
    const failed: number[] = [];
    const now = Date.now();
    try {
      for (const id of selectedIds) {
        try {
          const card = cardsById.get(id);
          const cfg = resolveDeckSchedule(
            globalSchedule,
            card ? decksById.get(card.deckId)?.meta : undefined
          );
          const until = studyDayBounds(now, cfg.dayCutoffHour).nextStartMs;
          const res = await tauri.flashcardBuryCard(id, until);
          buried.push({ cardId: id, previousBuriedUntil: res.previousBuriedUntil });
        } catch {
          failed.push(id);
        }
      }
      invalidateFlashcardQueries();
      if (failed.length === 0) {
        toast({
          type: "success",
          text: flashcardCount("batch.burySuccess", buried.length),
          duration: 4500,
          action: {
            label: flashcardTranslator.t("ui.undo"),
            onClick: () => {
              void Promise.all(
                buried.map(item => tauri.flashcardBuryCard(item.cardId, item.previousBuriedUntil))
              )
                .then(() => invalidateFlashcardQueries())
                .catch(() =>
                  toast({ type: "error", text: flashcardTranslator.t("ui.couldNotUndo") })
                );
            },
          },
        });
      } else {
        toast({
          type: "warning",
          text: flashcardTranslator.t("batch.buryPartial", {
            success: buried.length,
            failed: failed.length,
          }),
        });
      }
      onFinished();
    } finally {
      setBusy(false);
    }
  };

  const shown = open && count > 0;

  return (
    <>
      <div
        aria-hidden={shown ? undefined : true}
        inert={!shown}
        className={`bg-surface shadow-float absolute right-3.5 bottom-[calc(22px+var(--mobile-screen-safe-bottom))] left-3.5 z-40 flex gap-1 rounded-[20px] p-1.5 transition-transform duration-300 ${
          // 隐藏位移须含底距与安全区，否则浮条会露出半截
          shown
            ? "translate-y-0"
            : "translate-y-[calc(100%+22px+var(--mobile-screen-safe-bottom)+24px)]"
        }`}
        style={{ transitionTimingFunction: "var(--ease-bounce)" }}
      >
        <button
          type="button"
          disabled={busy}
          onClick={() => setSheet("move")}
          className="text-ink-1 bg-page flex flex-1 items-center justify-center gap-1 rounded-[15px] py-3 text-[12.5px] font-extrabold disabled:opacity-50"
        >
          <ArrowLeftRight size={15} className="flex-none" />
          {flashcardTranslator.t("ui.moveToDeck2")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void runBatch(allSuspended ? "resume" : "suspend", id => {
              const card = cardsById.get(id);
              if (!card) throw new Error("闪卡已不存在");
              return tauri.flashcardUpdateCard(id, cardSuspensionPatch(card, !allSuspended));
            })
          }
          className="text-ink-1 bg-page flex flex-1 items-center justify-center gap-1 rounded-[15px] py-3 text-[12.5px] font-extrabold disabled:opacity-50"
        >
          {allSuspended ? (
            <Play size={15} className="flex-none" />
          ) : (
            <Pause size={15} className="flex-none" />
          )}
          {allSuspended ? flashcardTranslator.t("ui.resume") : flashcardTranslator.t("ui.suspend")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void runBatchBury()}
          className="text-ink-1 bg-page flex flex-1 items-center justify-center gap-1 rounded-[15px] py-3 text-[11px] font-extrabold disabled:opacity-50"
        >
          <EyeOff size={14} className="flex-none" />
          {flashcardTranslator.t("ui.bury")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setRescheduleOpen(true)}
          className="text-ink-1 bg-page flex flex-1 items-center justify-center gap-1 rounded-[15px] py-3 text-[11px] font-extrabold disabled:opacity-50"
        >
          <CalendarClock size={14} className="flex-none" />
          {flashcardTranslator.t("ui.reschedule")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setSheet("level")}
          className="text-ink-1 bg-page flex flex-1 items-center justify-center gap-1 rounded-[15px] py-3 text-[12.5px] font-extrabold disabled:opacity-50"
        >
          <SlidersHorizontal size={15} className="flex-none" />
          {flashcardTranslator.t("ui.changeDifficulty")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirmDelete(true)}
          className="text-danger bg-page flex flex-1 items-center justify-center gap-1 rounded-[15px] py-3 text-[12.5px] font-extrabold disabled:opacity-50"
        >
          <Trash2 size={15} className="flex-none" />
          {flashcardTranslator.t("ui.delete")}
        </button>
      </div>

      {/* 移动到卡组 */}
      <BottomSheet
        open={sheet === "move"}
        title={flashcardCount("batch.moveTitle", count)}
        onClose={() => setSheet(null)}
      >
        <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto px-5 pb-7">
          {moveTargets.map(({ deck: item, path }) => (
            <button
              key={item.id}
              type="button"
              disabled={busy}
              onClick={() => {
                setSheet(null);
                void runBatch("move", id => tauri.flashcardUpdateCard(id, { deckId: item.id }));
              }}
              className="bg-page active:bg-hover flex items-center gap-3 rounded-[16px] p-3 text-left disabled:opacity-50"
            >
              <DeckIcon emoji={item.emoji} className="text-ink-2 size-5 flex-none text-[20px]" />
              <span className="text-ink-1 min-w-0 flex-1 truncate text-[14px] font-extrabold">
                {path}
              </span>
              <span className="text-ink-3 flex-none text-[11.5px] font-semibold">
                {flashcardCount("count.cards", item.stats?.totalCards ?? 0)}
              </span>
            </button>
          ))}
          {moveTargets.length === 0 ? (
            <div className="text-ink-3 py-4 text-center text-[13px] font-semibold">
              {flashcardTranslator.t("ui.createAnotherDeckOnTheHomePageBeforeMovingCards")}
            </div>
          ) : null}
        </div>
      </BottomSheet>

      <RescheduleSheet
        cardIds={rescheduleOpen ? [...selectedIds] : null}
        onClose={() => setRescheduleOpen(false)}
        onDone={onFinished}
      />

      {/* 批量改难度 */}
      <BottomSheet
        open={sheet === "level"}
        title={flashcardCount("batch.levelTitle", count)}
        onClose={() => setSheet(null)}
      >
        <div className="flex flex-col gap-2 px-5 pb-7">
          {(Object.keys(FLASHCARD_DIFFICULTY_MESSAGE) as FlashcardDifficulty[]).map(level => (
            <button
              key={level}
              type="button"
              disabled={busy}
              onClick={() => {
                setSheet(null);
                void runBatch("level", id => tauri.flashcardUpdateCard(id, { difficulty: level }));
              }}
              className="bg-page text-ink-1 active:bg-hover rounded-[16px] py-3.5 text-[14.5px] font-extrabold disabled:opacity-50"
            >
              {flashcardTranslator.t(FLASHCARD_DIFFICULTY_MESSAGE[level])}
            </button>
          ))}
        </div>
      </BottomSheet>

      <MobileConfirmDialog
        open={confirmDelete}
        title={flashcardCount("batch.deleteTitle", count)}
        description={flashcardTranslator.t(
          "ui.selectedCardsAndTheirReviewHistoriesWillBePermanentlyDeleted"
        )}
        danger
        confirmText={flashcardTranslator.t("ui.delete")}
        loading={busy}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void runBatch("delete", id => tauri.flashcardDeleteCard(id));
        }}
      />
    </>
  );
}
