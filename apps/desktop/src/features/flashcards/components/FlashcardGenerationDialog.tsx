import {
  flashcardsTranslator,
  flashcardsCount,
  flashcardsErrorText,
  useFlashcardsI18n,
  type FlashcardsMessageKey,
} from "../i18n";
import { TYPE_META } from "../model";
import { flattenDeckTree } from "../deckTree";
import { useMemo, useState } from "react";
import {
  Sparkles,
  CreditCard,
  Check,
  Edit2,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ArrowLeftRight,
  Layers,
} from "lucide-react";
import type { TagColor } from "@tau/ui";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  Input,
  Segmented,
  Select,
  Spinner,
  Tag,
  cn,
} from "@tau/ui";
import DeckIcon from "@tau/shared/deck-icon";
import { extractClozeGroupsFromNodes } from "@tau/shared/flashcard-cloze";
import {
  type AiFlashcardGenerationOptions,
  type AiFlashcardGranularity,
  type AiFlashcardStyle,
  type DedupMatchResult,
  type DedupResolution,
} from "@tau/shared/flashcard-generation";
import { extractPlainText } from "@/utils/flashcard";
import type { GeneratedFlashcard } from "../hooks/useFlashcardGeneration";
import type { FlashcardDeck } from "@/types";

interface FlashcardGenerationModalProps {
  open: boolean;
  onCancel: () => void;
  isGenerating: boolean;
  isPending: boolean;
  error: Error | null;
  generatedCards: GeneratedFlashcard[];
  selectedDeck: FlashcardDeck | null;
  decks?: FlashcardDeck[];
  onSelectDeck?: (deckId: number) => void;
  genOptions?: AiFlashcardGenerationOptions;
  onChangeGenOptions?: (patch: Partial<AiFlashcardGenerationOptions>) => void;
  onRegenerate?: () => void;
  dedupMatches?: Record<string, DedupMatchResult>;
  resolutions?: Record<string, DedupResolution>;
  onSetResolution?: (cardId: string, resolution: DedupResolution) => void;
  onKeepOnlyNovel?: () => void;
  onToggleCard: (cardId: string) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onConfirm: () => void;
  onChangeDeck: () => void;
  onEditCard: (card: GeneratedFlashcard) => void;
  isSaving?: boolean;
  dedupReady?: boolean;
}

const difficultyLabels: Record<string, { message: FlashcardsMessageKey; color: TagColor }> = {
  foundation: { message: "ui.foundation", color: "green" },
  standard: { message: "ui.standard", color: "blue" },
  advanced: { message: "ui.advanced", color: "orange" },
};

const TYPE_TOGGLES: Array<{
  value: AiFlashcardGenerationOptions["types"][number];
  labelKey: FlashcardsMessageKey;
}> = [
  { value: "qa", labelKey: "ui.questionAndAnswer" },
  { value: "cloze", labelKey: "blank.groupedShort" },
  { value: "reversible", labelKey: "reversible.short" },
  { value: "single-choice", labelKey: "ui.singleChoice" },
  { value: "boolean", labelKey: "ui.trueOrFalse" },
];

const STYLE_TOGGLES: Array<{ value: AiFlashcardStyle; labelKey: FlashcardsMessageKey }> = [
  { value: "reasoning", labelKey: "generation.styleReasoning" },
  { value: "contrast", labelKey: "generation.styleContrast" },
  { value: "exam", labelKey: "generation.styleExam" },
  { value: "formula", labelKey: "generation.styleFormula" },
];

const FlashcardGenerationModal = ({
  open,
  onCancel,
  isGenerating,
  isPending,
  error,
  generatedCards,
  selectedDeck,
  decks,
  onSelectDeck,
  genOptions,
  onChangeGenOptions,
  onRegenerate,
  dedupMatches,
  resolutions,
  onSetResolution,
  onKeepOnlyNovel,
  onToggleCard,
  onSelectAll,
  onDeselectAll,
  onConfirm,
  onChangeDeck,
  onEditCard,
  isSaving = false,
  dedupReady = true,
}: FlashcardGenerationModalProps) => {
  useFlashcardsI18n();
  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});

  const resolveCard = (card: GeneratedFlashcard): DedupResolution => {
    if (resolutions && resolutions[card.id]) return resolutions[card.id];
    return card.selected ? "add" : "skip";
  };

  const summary = useMemo(() => {
    let add = 0;
    let merge = 0;
    let skip = 0;
    let flagged = 0;
    for (const card of generatedCards) {
      const res = resolveCard(card);
      if (res === "add") add++;
      else if (res === "merge") merge++;
      else skip++;
      const m = dedupMatches?.[card.id];
      if (m && m.verdict !== "new") flagged++;
    }
    return { add, merge, skip, flagged, active: add + merge };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generatedCards, resolutions, dedupMatches]);

  const flatDecks = useMemo(() => (decks?.length ? flattenDeckTree(decks) : []), [decks]);

  const toggleType = (t: AiFlashcardGenerationOptions["types"][number]) => {
    if (!genOptions || !onChangeGenOptions) return;
    const exists = genOptions.types.includes(t);
    const next = exists ? genOptions.types.filter(x => x !== t) : [...genOptions.types, t];
    if (next.length === 0) return;
    onChangeGenOptions({ types: next });
  };

  const getPromptText = (card: GeneratedFlashcard): string => {
    const text = extractPlainText(card.prompt);
    if (card.type === "cloze") {
      return text.replace(/\{\{(?:c[1-6]::|blank:)([^}]+)\}\}/gi, "____");
    }
    return text;
  };

  const getAnswerPreview = (card: GeneratedFlashcard): string | null => {
    if (card.type === "qa" && card.data?.answer) return card.data.answer;
    if (card.type === "boolean" && card.data?.booleanAnswer !== undefined) {
      return card.data.booleanAnswer
        ? flashcardsTranslator.t("ui.true")
        : flashcardsTranslator.t("ui.false");
    }
    if ((card.type === "single-choice" || card.type === "multiple-choice") && card.data?.options) {
      return card.data.options
        .filter(opt => opt.isCorrect)
        .map(opt => opt.label)
        .join(", ");
    }
    if (card.type === "cloze" && card.data?.blanks) {
      return card.data.blanks.map(b => b.answer).join(", ");
    }
    return null;
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) onCancel();
      }}
      title={flashcardsTranslator.t("ui.generateFlashcardsWithAI")}
      icon={<Sparkles />}
      subtitle={flashcardsTranslator.t("generation.dialogSubtitle")}
      width={920}
      locked={isSaving}
      footer={
        <>
          {generatedCards.length > 0 && (
            <span className="text-ink-3 mr-auto text-[12px] tabular-nums">
              {flashcardsTranslator.t("generation.footerSummary", {
                add: summary.add,
                merge: summary.merge,
                skip: summary.skip,
              })}
            </span>
          )}
          <Button variant="secondary" onClick={onCancel} disabled={isSaving}>
            {flashcardsTranslator.t("ui.cancel")}
          </Button>
          <Button
            variant="primary"
            icon={Check}
            onClick={onConfirm}
            loading={isSaving}
            disabled={
              isGenerating || isSaving || !dedupReady || summary.active === 0 || !selectedDeck
            }
          >
            {flashcardsCount("creation.addCards", summary.active)}
          </Button>
        </>
      }
    >
      <DialogBody>
        {/* 顶栏：目标卡组内联切换（@tau/ui Select） */}
        <div className="border-line-1 rounded-tau-md bg-surface mb-3 flex flex-wrap items-center justify-between gap-3 border px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <DeckIcon emoji={selectedDeck?.emoji} className="text-ink-2 size-[18px] text-lg" />
            <span className="text-ink-3 text-[12px]">
              {flashcardsTranslator.t("capture.saveToDeck")}
            </span>
          </div>
          {flatDecks.length > 0 && onSelectDeck ? (
            <div className="min-w-[240px]">
              <Select
                value={selectedDeck ? String(selectedDeck.id) : ""}
                onValueChange={val => onSelectDeck(Number(val))}
                size="sm"
                options={flatDecks.map(({ deck, path }) => ({
                  value: String(deck.id),
                  label: path,
                }))}
              />
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-ink-1 text-tau-body font-medium">
                {selectedDeck?.name || flashcardsTranslator.t("ui.noDeckSelected")}
              </span>
              <button
                type="button"
                onClick={onChangeDeck}
                className="text-accent hover:text-accent-hover text-tau-sm transition-colors"
              >
                {flashcardsTranslator.t("ui.changeDeck")}
              </button>
            </div>
          )}
        </div>

        {/* 可控化生成参数条（纯白纸面 + 1px 细描边，绝不使用重米黄底） */}
        {genOptions && onChangeGenOptions && (
          <div className="border-line-1 rounded-tau-md bg-surface mb-4 flex flex-col gap-2.5 border px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                size="sm"
                label={flashcardsTranslator.t("generation.granularityLabel")}
                value={genOptions.granularity}
                onValueChange={(v: AiFlashcardGranularity) =>
                  onChangeGenOptions({ granularity: v })
                }
              >
                <Segmented.Item
                  value="concise"
                  label={flashcardsTranslator.t("generation.granularityConcise")}
                />
                <Segmented.Item
                  value="standard"
                  label={flashcardsTranslator.t("generation.granularityStandard")}
                />
                <Segmented.Item
                  value="deep"
                  label={flashcardsTranslator.t("generation.granularityDeep")}
                />
              </Segmented>

              <span className="bg-line-1 h-4 w-px" />

              <div className="flex flex-wrap items-center gap-1">
                {TYPE_TOGGLES.map(item => {
                  const active = genOptions.types.includes(item.value);
                  return (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleType(item.value)}
                      className={cn(
                        "ease-tau-out inline-flex h-6 cursor-pointer items-center rounded-[7px] border px-2 text-[11.5px] font-medium transition-colors",
                        active
                          ? "border-accent/40 bg-accent-soft text-accent-text"
                          : "border-line-1 bg-surface text-ink-3 hover:bg-hover hover:text-ink-1"
                      )}
                    >
                      {flashcardsTranslator.t(item.labelKey)}
                    </button>
                  );
                })}
              </div>

              <span className="flex-1" />

              <button
                type="button"
                aria-pressed={genOptions.enableDedup}
                onClick={() => onChangeGenOptions({ enableDedup: !genOptions.enableDedup })}
                className={cn(
                  "ease-tau-out inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors",
                  genOptions.enableDedup
                    ? "border-ok/35 bg-ok-soft text-ok"
                    : "border-line-1 bg-surface text-ink-3 hover:bg-hover hover:text-ink-1"
                )}
              >
                <ShieldCheck className="size-3.5" strokeWidth={1.75} />
                {flashcardsTranslator.t("dedup.smartDedup")}
              </button>

              {onRegenerate && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={RefreshCw}
                  disabled={isGenerating || isSaving}
                  onClick={onRegenerate}
                >
                  {flashcardsTranslator.t("generation.regenerate")}
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                {STYLE_TOGGLES.map(item => {
                  const active = genOptions.style === item.value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeGenOptions({ style: item.value })}
                      className={cn(
                        "ease-tau-out inline-flex h-6 cursor-pointer items-center rounded-[7px] px-2 text-[11.5px] transition-colors",
                        active
                          ? "bg-selected text-accent-text font-medium"
                          : "text-ink-3 hover:bg-hover hover:text-ink-2"
                      )}
                    >
                      {flashcardsTranslator.t(item.labelKey)}
                    </button>
                  );
                })}
              </div>
              <div className="min-w-[200px] flex-1">
                <Input
                  size="sm"
                  value={genOptions.extraInstruction ?? ""}
                  onChange={e => onChangeGenOptions({ extraInstruction: e.target.value })}
                  placeholder={flashcardsTranslator.t("generation.extraInstructionPlaceholder")}
                />
              </div>
            </div>
          </div>
        )}

        {/* 生成状态 */}
        {isGenerating && (
          <div className="border-line-1 bg-surface text-ink-2 rounded-tau-md text-tau-body mb-4 flex items-center gap-2 border px-4 py-3">
            <Spinner className="size-4" />
            <span>
              {isPending
                ? flashcardsTranslator.t("ui.waitingForTheModel")
                : flashcardsTranslator.t("ui.generatingFlashcards")}
            </span>
          </div>
        )}

        {error && (
          <div className="bg-danger-soft text-danger rounded-tau-md mb-4 p-4">
            <p className="text-tau-body">
              {flashcardsTranslator.t("creation.failed", { reason: flashcardsErrorText(error) })}
            </p>
          </div>
        )}

        {/* 候选卡片列表 */}
        {generatedCards.length > 0 && (
          <>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-ink-3 text-[12.5px] tabular-nums">
                {flashcardsTranslator.t("creation.selection", {
                  generated: generatedCards.length,
                  selected: summary.active,
                })}
              </span>
              <div className="flex items-center gap-1.5">
                {summary.flagged > 0 && onKeepOnlyNovel && (
                  <button
                    type="button"
                    onClick={onKeepOnlyNovel}
                    className="border-line-1 text-accent-text hover:bg-hover rounded-[7px] border px-2 py-1 text-[12px] font-medium transition-colors"
                  >
                    {flashcardsTranslator.t("dedup.keepOnlyNovel")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onSelectAll}
                  className="text-accent hover:bg-hover text-tau-sm rounded px-2 py-1 transition-colors"
                >
                  {flashcardsTranslator.t("ui.selectAll")}
                </button>
                <button
                  type="button"
                  onClick={onDeselectAll}
                  className="text-ink-3 hover:bg-hover hover:text-ink-2 text-tau-sm rounded px-2 py-1 transition-colors"
                >
                  {flashcardsTranslator.t("ui.deselectAll")}
                </button>
              </div>
            </div>

            <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
              {generatedCards.map(card => {
                const resolution = resolveCard(card);
                const match = dedupMatches?.[card.id];
                const isFlagged = Boolean(match && match.verdict !== "new" && match.matchedCard);
                const isDiffOpen = expandedDiffs[card.id] ?? isFlagged;
                const clozeGroups =
                  card.type === "cloze" ? extractClozeGroupsFromNodes(card.prompt) : [];
                const active = resolution === "add" || resolution === "merge";

                return (
                  <div
                    key={card.id}
                    className={cn(
                      "rounded-tau-md ease-tau-out bg-surface border p-3.5 transition-colors",
                      active ? "border-accent/55" : "border-line-1 opacity-75 hover:opacity-100"
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <div className="pt-0.5">
                        <Checkbox checked={active} onChange={() => onToggleCard(card.id)} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                          <Tag>{flashcardsTranslator.t(TYPE_META[card.type].labelKey)}</Tag>
                          {clozeGroups.length > 1 && (
                            <span className="bg-accent-soft text-accent-text inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
                              <Layers className="size-3" strokeWidth={1.75} />
                              {clozeGroups.map(g => `c${g}`).join("/")}
                            </span>
                          )}
                          {card.reversible && (
                            <span className="bg-accent-soft text-accent-text inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium">
                              <ArrowLeftRight className="size-3" strokeWidth={1.75} />
                              {flashcardsTranslator.t("reversible.short")}
                            </span>
                          )}
                          <Tag color={difficultyLabels[card.difficulty]?.color}>
                            {flashcardsTranslator.t(difficultyLabels[card.difficulty].message)}
                          </Tag>

                          {match && match.verdict === "new" && (
                            <span className="bg-ok-soft text-ok inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
                              <Check className="size-3" strokeWidth={2} />
                              {flashcardsTranslator.t("dedup.dedupNew", {
                                pct: match.similarityPct,
                              })}
                            </span>
                          )}
                          {isFlagged && match?.matchedCard && (
                            <span className="bg-warn-soft text-warn inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
                              <AlertTriangle className="size-3" strokeWidth={1.75} />
                              {flashcardsTranslator.t("dedup.dedupFlagged", {
                                pct: match.similarityPct,
                                id: match.matchedCard.id,
                              })}
                            </span>
                          )}
                        </div>

                        <p className="text-ink-1 text-[13.5px] leading-[1.6] font-medium">
                          {getPromptText(card)}
                        </p>
                        {getAnswerPreview(card) && (
                          <p className="text-ink-3 mt-1 line-clamp-2 text-[12.5px]">
                            {flashcardsTranslator.t("creation.answer", {
                              answer: getAnswerPreview(card) ?? "",
                            })}
                          </p>
                        )}

                        {/* 撞题/相似双栏对比与三选一处置 */}
                        {isFlagged && match?.matchedCard && onSetResolution && (
                          <div className="mt-2.5 flex flex-col gap-2">
                            {isDiffOpen && (
                              <div className="border-line-1 bg-hover/40 grid grid-cols-2 gap-3 rounded-[9px] border p-2.5 text-[12px]">
                                <div className="min-w-0">
                                  <div className="text-ink-3 mb-1 flex items-center gap-1.5 text-[11px] tabular-nums">
                                    <span>
                                      {flashcardsTranslator.t("dedup.existingCardMeta", {
                                        id: match.matchedCard.id,
                                        stability:
                                          match.matchedCard.stability != null
                                            ? match.matchedCard.stability.toFixed(1)
                                            : "0",
                                        reviews: match.matchedCard.reviewCount,
                                      })}
                                    </span>
                                  </div>
                                  <p className="text-ink-1 line-clamp-2 font-medium">
                                    {match.matchedCard.promptText}
                                  </p>
                                  {match.matchedCard.answerText && (
                                    <p className="text-ink-3 mt-0.5 line-clamp-2">
                                      {match.matchedCard.answerText}
                                    </p>
                                  )}
                                </div>
                                <div className="border-line-1 min-w-0 border-l pl-3">
                                  <div className="text-ink-3 mb-1 text-[11px]">
                                    {flashcardsTranslator.t("dedup.incomingCandidateLabel")}
                                  </div>
                                  <p className="text-ink-1 line-clamp-2 font-medium">
                                    {getPromptText(card)}
                                  </p>
                                  {getAnswerPreview(card) && (
                                    <p className="text-ink-3 mt-0.5 line-clamp-2">
                                      {getAnswerPreview(card)}
                                    </p>
                                  )}
                                </div>
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {(
                                [
                                  ["skip", "dedup.resolutionSkip"],
                                  ["merge", "dedup.resolutionMerge"],
                                  ["add", "dedup.resolutionAdd"],
                                ] as const
                              ).map(([value, key]) => {
                                const picked = resolution === value;
                                return (
                                  <button
                                    key={value}
                                    type="button"
                                    onClick={() => onSetResolution(card.id, value)}
                                    className={cn(
                                      "ease-tau-out inline-flex h-6 cursor-pointer items-center rounded-[7px] border px-2 text-[11.5px] font-medium transition-colors",
                                      picked
                                        ? "border-accent/45 bg-accent-soft text-accent-text"
                                        : "border-line-1 bg-surface text-ink-2 hover:bg-hover"
                                    )}
                                  >
                                    {flashcardsTranslator.t(key)}
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedDiffs(prev => ({ ...prev, [card.id]: !isDiffOpen }))
                                }
                                className="text-ink-3 hover:text-ink-1 ml-auto inline-flex cursor-pointer items-center gap-0.5 text-[11.5px]"
                              >
                                {isDiffOpen ? (
                                  <>
                                    {flashcardsTranslator.t("dedup.collapseDiff")}
                                    <ChevronUp className="size-3.5" />
                                  </>
                                ) : (
                                  <>
                                    {flashcardsTranslator.t("dedup.expandDiff")}
                                    <ChevronDown className="size-3.5" />
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onEditCard(card)}
                        className="text-ink-3 hover:bg-hover hover:text-ink-2 rounded-tau-sm p-2 transition-colors"
                        title={flashcardsTranslator.t("ui.editFlashcard")}
                      >
                        <Edit2 className="size-4" strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* 空态 */}
        {!isGenerating && !error && generatedCards.length === 0 && (
          <div className="py-12 text-center">
            <CreditCard className="text-ink-3 mx-auto mb-3 size-12 opacity-40" strokeWidth={1.75} />
            <p className="text-ink-3 text-tau-body">
              {flashcardsTranslator.t("ui.waitingForFlashcards")}
            </p>
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
};

export default FlashcardGenerationModal;
