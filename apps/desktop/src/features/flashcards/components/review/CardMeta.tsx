import { flashcardsTranslator, useFlashcardsI18n } from "../../i18n";
import { extractCardSrs, isCardLeech } from "@tau/shared/flashcard-schedule";
import type { FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";
import type { Flashcard, FlashcardDeck } from "@/types";
import { Button, IconButton, Menu, cn } from "@tau/ui";
import {
  BookOpen,
  CalendarClock,
  EyeOff,
  FileText,
  Flame,
  Globe,
  MoreHorizontal,
  Pause,
  Pencil,
  SkipForward,
  Square,
  Undo2,
  Volume2,
} from "lucide-react";
import { MOD } from "../../overlay";
import { DeckMark, StatusDot, TypeChip } from "../FlashcardBits";

export function CardMeta({
  card,
  deck,
  relearnCount = 0,
  leechThreshold = 8,
  siblingsAutoBury = false,
  sourceAnchor = null,
  sourceAnchorOpen = false,
  onToggleSourceAnchor,
  canUndo,
  busy,
  ttsSpeaking = false,
  ttsLoading = false,
  ttsRate = 1,
  onToggleSpeak,
  onCycleTtsRate,
  onEdit,
  onBury,
  onReschedule,
  onSuspend,
  onUndo,
  onSkip,
}: {
  card: Flashcard;
  deck: FlashcardDeck | undefined;
  relearnCount?: number;
  leechThreshold?: number;
  siblingsAutoBury?: boolean;
  sourceAnchor?: FlashcardSourceAnchor | null;
  sourceAnchorOpen?: boolean;
  onToggleSourceAnchor?(): void;
  canUndo: boolean;
  busy: boolean;
  ttsSpeaking?: boolean;
  ttsLoading?: boolean;
  ttsRate?: number;
  onToggleSpeak?(): void;
  onCycleTtsRate?(): void;
  onEdit(): void;
  onBury?(): void;
  onReschedule?(): void;
  onSuspend(): void;
  onUndo(): void;
  onSkip(): void;
}) {
  useFlashcardsI18n();
  const isLeech = isCardLeech(card, leechThreshold);
  const lapses = extractCardSrs(card.data).lapses;
  const AnchorIcon =
    sourceAnchor?.kind === "web-url"
      ? Globe
      : sourceAnchor?.kind === "material"
        ? BookOpen
        : FileText;
  return (
    <div className="mb-4 flex flex-col gap-2.5">
      {isLeech && (
        <div className="border-warn/30 bg-warn-soft/75 text-warn flex flex-wrap items-center justify-between gap-2 rounded-[11px] border px-3 py-2 text-[12px]">
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            <Flame size={14} className="shrink-0" />
            <span className="truncate">
              {flashcardsTranslator.t("leech.reviewBanner", { lapses })}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="secondary" disabled={busy} onClick={onEdit}>
              {flashcardsTranslator.t("leech.splitEdit")}
            </Button>
            {onBury && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onBury}>
                {flashcardsTranslator.t("ui.buryCard")}
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="text-ink-3 flex flex-wrap items-center gap-2 text-[12px]">
        {deck && (
          <span className="text-ink-2 inline-flex items-center gap-1.5">
            <DeckMark deck={deck} size="sm" />
            {deck.name}
          </span>
        )}
        <TypeChip type={card.type} />
        {card.type === "cloze" && card.data.clozeGroup != null && (
          <span className="bg-accent-soft text-accent-text rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
            {flashcardsTranslator.t("blank.groupBadge", { group: card.data.clozeGroup })}
          </span>
        )}
        {card.type === "qa" && card.data.reversiblePair && (
          <span className="bg-accent-soft text-accent-text rounded-full px-2 py-0.5 text-[11px] font-medium">
            {card.data.reversiblePair.direction === "reverse"
              ? flashcardsTranslator.t("reversible.reverseBadge")
              : flashcardsTranslator.t("reversible.forwardBadge")}
          </span>
        )}
        {siblingsAutoBury && (
          <span className="bg-hover text-ink-3 rounded-full px-2 py-0.5 text-[11px]">
            {flashcardsTranslator.t("review.siblingsBuryBadge")}
          </span>
        )}
        <StatusDot status={card.status} />
        {relearnCount > 0 && (
          <span className="bg-warn-soft text-warn rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
            {flashcardsTranslator.t("review.relearnBadge", { count: relearnCount + 1 })}
          </span>
        )}
        <span className="flex-1" />
        {sourceAnchor && onToggleSourceAnchor && (
          <button
            type="button"
            onClick={onToggleSourceAnchor}
            disabled={busy}
            title={sourceAnchor.title}
            aria-pressed={sourceAnchorOpen}
            className={cn(
              "ease-tau-out inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium transition-colors",
              sourceAnchorOpen
                ? "bg-selected text-accent-text"
                : "text-ink-3 hover:bg-hover hover:text-ink-1"
            )}
          >
            <AnchorIcon className="size-3.5" strokeWidth={1.75} />
            <span>{flashcardsTranslator.t("source.contextButton")}</span>
          </button>
        )}
        {onToggleSpeak && (
          <div className="inline-flex items-center gap-0.5">
            <button
              type="button"
              onClick={onToggleSpeak}
              disabled={busy}
              title={flashcardsTranslator.t("tts.shortcut")}
              aria-pressed={ttsSpeaking}
              className={cn(
                "ease-tau-out inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium transition-colors",
                ttsSpeaking || ttsLoading
                  ? "bg-selected text-accent-text"
                  : "text-ink-3 hover:bg-hover hover:text-ink-1"
              )}
            >
              {ttsSpeaking ? (
                <Square className="size-3 fill-current" strokeWidth={1.75} />
              ) : (
                <Volume2 className="size-3.5" strokeWidth={1.75} />
              )}
              <span>
                {ttsLoading
                  ? flashcardsTranslator.t("tts.loading")
                  : ttsSpeaking
                    ? flashcardsTranslator.t("tts.stop")
                    : flashcardsTranslator.t("tts.speak")}
              </span>
            </button>
            {onCycleTtsRate && (
              <button
                type="button"
                onClick={onCycleTtsRate}
                disabled={busy}
                title={flashcardsTranslator.t("tts.rateTooltip")}
                className="text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out inline-flex h-6 cursor-pointer items-center rounded-[7px] px-1.5 text-[11px] font-medium tabular-nums transition-colors"
              >
                {`${ttsRate}x`}
              </button>
            )}
          </div>
        )}
        {onBury && (
          <IconButton
            aria-label={flashcardsTranslator.t("review.buryHint")}
            title={flashcardsTranslator.t("review.buryHint")}
            onClick={onBury}
            className="size-6"
            disabled={busy}
          >
            <EyeOff size={13} strokeWidth={1.75} />
          </IconButton>
        )}
        {onReschedule && (
          <IconButton
            aria-label={flashcardsTranslator.t("ui.reschedule")}
            title={flashcardsTranslator.t("ui.reschedule")}
            onClick={onReschedule}
            className="size-6"
            disabled={busy}
          >
            <CalendarClock size={13} strokeWidth={1.75} />
          </IconButton>
        )}
        <IconButton
          aria-label={flashcardsTranslator.t("ui.editE")}
          title={flashcardsTranslator.t("ui.editE")}
          onClick={onEdit}
          className="size-6"
          disabled={busy}
        >
          <Pencil size={13} strokeWidth={1.75} />
        </IconButton>
        <Menu
          align="end"
          trigger={
            <IconButton
              aria-label={flashcardsTranslator.t("ui.more2")}
              title={flashcardsTranslator.t("ui.more2")}
              className="size-6"
              disabled={busy}
            >
              <MoreHorizontal size={14} strokeWidth={1.75} />
            </IconButton>
          }
        >
          {onBury && (
            <Menu.Item
              icon={<EyeOff className="size-[15px]" strokeWidth={1.75} />}
              kbd="B"
              onSelect={onBury}
            >
              {flashcardsTranslator.t("ui.buryCard")}
            </Menu.Item>
          )}
          {onReschedule && (
            <Menu.Item
              icon={<CalendarClock className="size-[15px]" strokeWidth={1.75} />}
              onSelect={onReschedule}
            >
              {flashcardsTranslator.t("ui.reschedule")}
            </Menu.Item>
          )}
          <Menu.Item
            icon={<Pause className="size-[15px]" strokeWidth={1.75} />}
            kbd="S"
            onSelect={onSuspend}
          >
            {flashcardsTranslator.t("ui.suspendThisCard")}
          </Menu.Item>
          <Menu.Item
            icon={<Undo2 className="size-[15px]" strokeWidth={1.75} />}
            kbd={`${MOD}Z`}
            disabled={!canUndo}
            onSelect={onUndo}
          >
            {flashcardsTranslator.t("ui.undoPreviousRating")}
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item
            icon={<SkipForward className="size-[15px]" strokeWidth={1.75} />}
            onSelect={onSkip}
          >
            {flashcardsTranslator.t("ui.skipToTheEnd")}
          </Menu.Item>
        </Menu>
      </div>
    </div>
  );
}
