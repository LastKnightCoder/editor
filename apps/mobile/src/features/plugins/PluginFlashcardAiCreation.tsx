import { usePluginFlashcardAiI18n } from "./PluginFlashcardAiCreation.i18n";
import { flashcardTranslator } from "../flashcard/i18n";
import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { type Descendant } from "slate";
import type { PluginFlashcardDraft } from "@tau/plugins";
import {
  DEFAULT_AI_GENERATION_OPTIONS,
  matchCandidateAgainstExisting,
  type AiFlashcardGenerationOptions,
  type AiFlashcardGranularity,
  type AiFlashcardStyle,
  type DedupExistingCardLike,
  type DedupMatchResult,
  type DedupResolution,
} from "@tau/shared/flashcard-generation";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { getDeckSubtreeIds } from "@tau/shared/flashcard-schedule";
import type { MobileFlashcardRequest } from "../../app/plugins/flashcards";
import type { MobileFlashcardDraft } from "../flashcard/generation";
import { BottomSheet } from "../../components/BottomSheet";
import { PageHeader } from "../../components/PageHeader";
import { toast } from "../../components/toast";
import { mobileMarkdown } from "../../services/editorMarkdown";
import * as tauri from "../../services/tauri";
import { richTextPlainText } from "../../utils/richTextText";
import { CardEditPage } from "../flashcard/CardEditPage";
import { FLASHCARD_TYPE_META } from "../flashcard/constants";
import { invalidateFlashcardQueries } from "../flashcard/queries";

function draftAnswerText(draft: PluginFlashcardDraft): string {
  if (draft.type === "qa") return draft.data?.answer ?? "";
  if (draft.type === "boolean") return draft.data?.booleanAnswer ? "true" : "false";
  if (draft.type === "single-choice" || draft.type === "multiple-choice") {
    return (draft.data?.options ?? [])
      .filter(o => o.isCorrect)
      .map(o => o.label)
      .join(" ");
  }
  return "";
}

function textToPromptParagraph(text: string): PluginFlashcardDraft["prompt"] {
  return [{ type: "paragraph", children: [{ type: "formatted", text }] }];
}

function isDefaultGenOptions(opts: AiFlashcardGenerationOptions): boolean {
  return (
    opts.granularity === DEFAULT_AI_GENERATION_OPTIONS.granularity &&
    opts.style === DEFAULT_AI_GENERATION_OPTIONS.style &&
    opts.enableDedup === DEFAULT_AI_GENERATION_OPTIONS.enableDedup &&
    !(opts.extraInstruction ?? "").trim() &&
    opts.types.length === DEFAULT_AI_GENERATION_OPTIONS.types.length &&
    opts.types.every((t, i) => t === DEFAULT_AI_GENERATION_OPTIONS.types[i])
  );
}

type FlashcardMsgKey = Parameters<typeof flashcardTranslator.t>[0];
type AiFlashcardTypeChoice = AiFlashcardGenerationOptions["types"][number];

const GRANULARITY_CHOICES: Array<{ value: AiFlashcardGranularity; key: FlashcardMsgKey }> = [
  { value: "concise", key: "generation.granularityConcise" },
  { value: "standard", key: "generation.granularityStandard" },
  { value: "deep", key: "generation.granularityDeep" },
];

const TYPE_CHOICES: Array<{ value: AiFlashcardTypeChoice; key: FlashcardMsgKey }> = [
  { value: "qa", key: FLASHCARD_TYPE_META.qa.labelKey },
  { value: "cloze", key: "blank.groupedShort" },
  { value: "reversible", key: "reversible.short" },
  { value: "single-choice", key: FLASHCARD_TYPE_META["single-choice"].labelKey },
  { value: "boolean", key: FLASHCARD_TYPE_META.boolean.labelKey },
];

const STYLE_CHOICES: Array<{ value: AiFlashcardStyle; key: FlashcardMsgKey }> = [
  { value: "reasoning", key: "generation.styleReasoning" },
  { value: "contrast", key: "generation.styleContrast" },
  { value: "exam", key: "generation.styleExam" },
  { value: "formula", key: "generation.styleFormula" },
];

export function PluginFlashcardAiCreation({
  request,
  deckId,
  content,
  onBack,
  onCompleted,
}: {
  request: MobileFlashcardRequest;
  deckId: number;
  content: Descendant[];
  onBack(): void;
  onCompleted(): void;
}) {
  const { t, locale } = usePluginFlashcardAiI18n();
  const [source, setSource] = useState(() => mobileMarkdown.getMarkdown(content));
  const [genOptions, setGenOptions] = useState<AiFlashcardGenerationOptions>(
    DEFAULT_AI_GENERATION_OPTIONS
  );
  const [drafts, setDrafts] = useState<MobileFlashcardDraft[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [saved, setSaved] = useState<number[]>([]);
  const [manualResolutions, setManualResolutions] = useState<Record<number, DedupResolution>>({});
  const [existingCards, setExistingCards] = useState<DedupExistingCardLike[]>([]);
  const [dedupReviewIdx, setDedupReviewIdx] = useState<number | null>(null);
  const [batchSaving, setBatchSaving] = useState(false);

  // 拉取目标卡组已有卡片用于 AI 候选去重比对
  useEffect(() => {
    if (!genOptions.enableDedup) {
      setExistingCards([]);
      return;
    }
    let cancelled = false;
    void tauri
      .flashcardListDecks()
      .then(decks => {
        request.signal.throwIfAborted();
        return tauri.flashcardListCards({ deckIds: getDeckSubtreeIds(decks, deckId) });
      })
      .then(cards => {
        if (cancelled || request.signal.aborted || !Array.isArray(cards)) return;
        setExistingCards(
          cards.map(c => ({
            id: c.id,
            deckId: c.deckId,
            promptText: richTextPlainText(c.prompt),
            answerText:
              c.type === "qa"
                ? (c.data.answer ?? "")
                : c.type === "single-choice" || c.type === "multiple-choice"
                  ? (c.data.options ?? [])
                      .filter(o => o.isCorrect)
                      .map(o => o.label)
                      .join(" ")
                  : "",
            stability: c.memoryStability ?? null,
            reviewCount: c.reviewCount ?? 0,
          }))
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [deckId, genOptions.enableDedup, request]);

  const dedupMatches = useMemo<Record<number, DedupMatchResult>>(() => {
    if (!genOptions.enableDedup || !drafts.length || !existingCards.length) return {};
    const out: Record<number, DedupMatchResult> = {};
    drafts.forEach((draft, idx) => {
      out[idx] = matchCandidateAgainstExisting(
        {
          promptText: richTextPlainText(draft.prompt),
          answerText: draftAnswerText(draft),
        },
        existingCards
      );
    });
    return out;
  }, [drafts, existingCards, genOptions.enableDedup]);

  const resolutions = useMemo<Record<number, DedupResolution>>(() => {
    const out: Record<number, DedupResolution> = {};
    drafts.forEach((_, idx) => {
      const explicit = manualResolutions[idx];
      if (explicit) {
        out[idx] = explicit;
      } else if (genOptions.enableDedup && dedupMatches[idx]) {
        out[idx] = dedupMatches[idx].defaultResolution;
      } else {
        out[idx] = "add";
      }
    });
    return out;
  }, [drafts, manualResolutions, dedupMatches, genOptions.enableDedup]);

  const generation = useMutation({
    mutationFn: () =>
      isDefaultGenOptions(genOptions)
        ? request.generate(source)
        : request.generate(source, genOptions),
    onSuccess: cards => {
      if (!request.signal.aborted) {
        setDrafts(cards);
        setSaved([]);
        setManualResolutions({});
      }
    },
  });

  const toggleTypeChoice = (choice: AiFlashcardTypeChoice) => {
    setGenOptions(prev => {
      const exists = prev.types.includes(choice);
      const next = exists ? prev.types.filter(item => item !== choice) : [...prev.types, choice];
      return { ...prev, types: next.length > 0 ? next : [choice] };
    });
  };

  const keepOnlyNovel = () => {
    const next: Record<number, DedupResolution> = {};
    drafts.forEach((_, idx) => {
      const match = dedupMatches[idx];
      next[idx] = !match || match.verdict === "new" ? "add" : "skip";
    });
    setManualResolutions(next);
  };

  const saveOneDraft = async (draft: MobileFlashcardDraft): Promise<number> => {
    request.signal.throwIfAborted();
    const variants = expandFlashcardDraft(
      { ...draft, deckId },
      {
        reversible: draft.reversible,
        textToNodes: textToPromptParagraph,
        plainText: richTextPlainText,
      }
    );
    await request.saveMany(variants);
    return variants.length;
  };

  const pendingCounts = useMemo(() => {
    let add = 0;
    let merge = 0;
    drafts.forEach((_, idx) => {
      if (saved.includes(idx)) return;
      const res = resolutions[idx] ?? "add";
      if (res === "add") add += 1;
      else if (res === "merge" && dedupMatches[idx]?.matchedCard) merge += 1;
    });
    return { add, merge };
  }, [drafts, saved, resolutions, dedupMatches]);

  const handleBatchWrite = async () => {
    if (batchSaving) return;
    if (pendingCounts.add === 0 && pendingCounts.merge === 0) {
      request.complete();
      onCompleted();
      return;
    }
    setBatchSaving(true);
    let addedCards = 0;
    let mergedCards = 0;
    const newlySaved: number[] = [];
    try {
      for (let idx = 0; idx < drafts.length; idx++) {
        if (saved.includes(idx)) continue;
        request.signal.throwIfAborted();
        const draft = drafts[idx];
        const res = resolutions[idx] ?? "add";
        if (res === "skip") continue;

        const match = dedupMatches[idx];
        if (res === "merge" && match?.matchedCard) {
          await request.merge(match.matchedCard.id, draft);
          mergedCards += 1;
          newlySaved.push(idx);
          continue;
        }
        addedCards += await saveOneDraft(draft);
        newlySaved.push(idx);
      }

      if (newlySaved.length > 0) {
        setSaved(prev => [...new Set([...prev, ...newlySaved])]);
        invalidateFlashcardQueries();
      }
      if (mergedCards > 0) {
        toast.success(
          flashcardTranslator.t("generation.savedWithMerge", {
            added: addedCards,
            merged: mergedCards,
          })
        );
      } else if (addedCards > 0) {
        toast.success(flashcardTranslator.t("generation.batchSaved", { count: addedCards }));
      }
      request.complete();
      onCompleted();
    } catch (error) {
      if (newlySaved.length > 0) {
        setSaved(prev => [...new Set([...prev, ...newlySaved])]);
        invalidateFlashcardQueries();
      }
      if (!request.signal.aborted) {
        toast.error(
          error instanceof Error ? error.message : flashcardTranslator.t("ui.couldNotSaveFlashcard")
        );
      }
    } finally {
      setBatchSaving(false);
    }
  };

  if (editing !== null) {
    const draft = drafts[editing];
    return (
      <CardEditPage
        key={editing}
        deckId={deckId}
        cardId={-1}
        type={draft.type}
        initialDraft={draft}
        backWithinPage
        createCard={input =>
          saveOneDraft({ ...draft, ...input, reversible: draft.reversible }).then(() => undefined)
        }
        onBack={() => setEditing(null)}
        onSaved={() => {
          setSaved(previous => (previous.includes(editing) ? previous : [...previous, editing]));
          setEditing(null);
        }}
        onError={(error, fallback) => {
          if (!request.signal.aborted)
            toast.error(error instanceof Error ? error.message : fallback);
        }}
      />
    );
  }

  const activeDedupMatch = dedupReviewIdx !== null ? dedupMatches[dedupReviewIdx] : undefined;
  const activeDedupDraft = dedupReviewIdx !== null ? drafts[dedupReviewIdx] : undefined;

  const renderControlBar = () => (
    <div className="border-line-1 bg-surface space-y-3 rounded-[16px] border p-3.5">
      <div className="space-y-1.5">
        <div className="text-ink-3 text-[11px] font-extrabold">
          {flashcardTranslator.t("generation.granularityLabel")}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {GRANULARITY_CHOICES.map(item => {
            const active = genOptions.granularity === item.value;
            return (
              <button
                key={item.value}
                type="button"
                disabled={generation.isPending}
                onClick={() => setGenOptions(prev => ({ ...prev, granularity: item.value }))}
                className={`rounded-[10px] border px-2 py-1.5 text-[11.5px] font-bold transition-colors ${
                  active
                    ? "border-accent/45 bg-accent-soft text-accent-text"
                    : "border-line-1 bg-surface text-ink-2"
                }`}
              >
                {flashcardTranslator.t(item.key)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {TYPE_CHOICES.map(item => {
          const active = genOptions.types.includes(item.value);
          return (
            <button
              key={item.value}
              type="button"
              disabled={generation.isPending}
              onClick={() => toggleTypeChoice(item.value)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                active
                  ? "border-accent/45 bg-accent-soft text-accent-text"
                  : "border-line-1 bg-surface text-ink-3"
              }`}
            >
              {flashcardTranslator.t(item.key)}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {STYLE_CHOICES.map(item => {
            const active = genOptions.style === item.value;
            return (
              <button
                key={item.value}
                type="button"
                disabled={generation.isPending}
                onClick={() => setGenOptions(prev => ({ ...prev, style: item.value }))}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  active
                    ? "border-accent/45 bg-accent-soft text-accent-text"
                    : "border-line-1 bg-surface text-ink-3"
                }`}
              >
                {flashcardTranslator.t(item.key)}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={genOptions.enableDedup}
          disabled={generation.isPending}
          onClick={() => setGenOptions(prev => ({ ...prev, enableDedup: !prev.enableDedup }))}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold ${
            genOptions.enableDedup
              ? "border-accent/45 bg-accent-soft text-accent-text"
              : "border-line-1 bg-surface text-ink-3"
          }`}
        >
          <span>{flashcardTranslator.t("dedup.smartDedup")}</span>
        </button>
      </div>

      <input
        type="text"
        value={genOptions.extraInstruction ?? ""}
        disabled={generation.isPending}
        onChange={event =>
          setGenOptions(prev => ({ ...prev, extraInstruction: event.target.value }))
        }
        placeholder={flashcardTranslator.t("generation.extraInstructionPlaceholder")}
        className="border-line-1 bg-surface text-ink-1 placeholder:text-ink-4 w-full rounded-[10px] border px-3 py-2 text-[12px] outline-none"
      />
    </div>
  );

  return (
    <div className="mobile-kb-screen bg-page flex h-full flex-col">
      <PageHeader title={t("title")} onBack={onBack} />
      <div className="mobile-page-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-3">
        {!drafts.length ? (
          <>
            <label className="text-ink-2 text-tau-body block space-y-2 font-semibold">
              <span>{t("source")}</span>
              <textarea
                aria-label={t("source")}
                value={source}
                disabled={generation.isPending}
                onChange={event => setSource(event.target.value)}
                placeholder={t("placeholder")}
                className="bg-surface text-ink-1 border-line-1 rounded-tau-lg min-h-48 w-full border p-4 outline-none"
              />
            </label>
            {renderControlBar()}
            <p className="text-ink-3 text-tau-sm">{t("hint")}</p>
            {generation.error && (
              <p role="alert" className="text-danger text-tau-sm">
                {generation.error.message}
              </p>
            )}
            <button
              type="button"
              disabled={generation.isPending || !source.trim()}
              onClick={() => generation.mutate()}
              className="bg-accent text-ink-inverse rounded-tau-lg w-full px-4 py-3 font-semibold disabled:opacity-45"
            >
              {t(generation.isPending ? "generating" : "generate")}
            </button>
            {generation.isPending && (
              <button type="button" className="text-ink-2 w-full py-3" onClick={onBack}>
                {t("cancel")}
              </button>
            )}
          </>
        ) : (
          <>
            {renderControlBar()}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-ink-2 text-tau-body">
                {t("summary", {
                  generated: drafts.length.toLocaleString(locale),
                  saved: saved.length.toLocaleString(locale),
                })}
              </p>
              <div className="flex items-center gap-1.5">
                {genOptions.enableDedup && Object.keys(dedupMatches).length > 0 ? (
                  <button
                    type="button"
                    disabled={batchSaving || generation.isPending}
                    onClick={keepOnlyNovel}
                    className="border-line-1 bg-surface text-ink-2 active:bg-hover rounded-full border px-2.5 py-1 text-[11px] font-bold"
                  >
                    {flashcardTranslator.t("dedup.keepOnlyNovel")}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={batchSaving || generation.isPending}
                  onClick={() => generation.mutate()}
                  className="border-line-1 bg-surface text-accent-text active:bg-hover rounded-full border px-2.5 py-1 text-[11px] font-bold"
                >
                  {flashcardTranslator.t("generation.regenerate")}
                </button>
              </div>
            </div>
            {drafts.map((draft, index) => {
              const match = dedupMatches[index];
              const isFlagged = Boolean(match && match.verdict !== "new" && match.matchedCard);
              const isSaved = saved.includes(index);
              const res = resolutions[index] ?? "add";
              const isSkipped = !isSaved && res === "skip";
              const isMergePlanned = !isSaved && res === "merge" && Boolean(match?.matchedCard);
              return (
                <button
                  type="button"
                  key={index}
                  disabled={isSaved || batchSaving}
                  onClick={() => {
                    if (isFlagged) setDedupReviewIdx(index);
                    else setEditing(index);
                  }}
                  className={`bg-surface border-line-1 shadow-card rounded-tau-lg block w-full space-y-2 border p-4 text-left transition-opacity disabled:opacity-45 ${
                    isSkipped ? "opacity-55" : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-accent-text text-tau-sm font-bold">
                      {flashcardTranslator.t(FLASHCARD_TYPE_META[draft.type].labelKey)} ·{" "}
                      {isSaved
                        ? t("saved")
                        : isSkipped
                          ? flashcardTranslator.t("dedup.skippedLabel")
                          : isMergePlanned
                            ? flashcardTranslator.t("dedup.plannedMergeBadge")
                            : t("editSave")}
                    </span>
                    {draft.reversible ? (
                      <span className="border-line-1 bg-surface text-ink-2 rounded-full border px-2 py-0.5 text-[10.5px] font-bold">
                        {flashcardTranslator.t("reversible.short")}
                      </span>
                    ) : null}
                    {isFlagged && match?.matchedCard ? (
                      <span className="bg-warn-soft text-warn rounded-full px-2 py-0.5 text-[10.5px] font-extrabold tabular-nums">
                        {flashcardTranslator.t("dedup.dedupFlagged", {
                          pct: match.similarityPct,
                          id: match.matchedCard.id,
                        })}
                      </span>
                    ) : null}
                  </div>
                  <span className="text-ink-1 text-tau-body block whitespace-pre-wrap">
                    {richTextPlainText(draft.prompt)}
                  </span>
                </button>
              );
            })}

            {pendingCounts.add > 0 || pendingCounts.merge > 0 ? (
              <button
                type="button"
                disabled={batchSaving || generation.isPending}
                onClick={() => void handleBatchWrite()}
                className="bg-accent text-ink-inverse rounded-tau-lg w-full px-4 py-3 font-semibold disabled:opacity-50"
              >
                {flashcardTranslator.t("generation.batchConfirmCta", {
                  add: pendingCounts.add,
                  merge: pendingCounts.merge,
                })}
              </button>
            ) : null}

            <button
              type="button"
              disabled={batchSaving}
              onClick={() => {
                request.complete();
                onCompleted();
              }}
              className={`rounded-tau-lg w-full px-4 py-3 font-semibold ${
                pendingCounts.add > 0 || pendingCounts.merge > 0
                  ? "border-line-1 bg-surface text-ink-2 border"
                  : "bg-accent text-ink-inverse"
              }`}
            >
              {t("done")}
            </button>
          </>
        )}
      </div>

      {/* 撞题去重确认 BottomSheet（纯白纸面 + 1px 细描边，绝不重米黄块） */}
      <BottomSheet
        open={dedupReviewIdx !== null && Boolean(activeDedupMatch?.matchedCard)}
        dismissible={!batchSaving}
        title={flashcardTranslator.t("dedup.dedupSheetTitle")}
        onClose={() => setDedupReviewIdx(null)}
      >
        {dedupReviewIdx !== null && activeDedupMatch?.matchedCard && activeDedupDraft ? (
          <div className="flex flex-col gap-3 px-5 pb-7">
            <div className="border-line-1 bg-surface rounded-[14px] border p-3.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold">
                <span className="text-warn tabular-nums">
                  {flashcardTranslator.t("dedup.dedupFlagged", {
                    pct: activeDedupMatch.similarityPct,
                    id: activeDedupMatch.matchedCard.id,
                  })}
                </span>
                <span className="text-ink-3 tabular-nums">
                  {flashcardTranslator.t("dedup.stabilityShort", {
                    days:
                      activeDedupMatch.matchedCard.stability != null
                        ? activeDedupMatch.matchedCard.stability.toFixed(1)
                        : "0",
                  })}
                </span>
              </div>
              <div className="text-ink-1 text-[13.5px] leading-[1.55] font-bold">
                {activeDedupMatch.matchedCard.promptText}
              </div>
              {activeDedupMatch.matchedCard.answerText ? (
                <div className="text-ink-3 mt-1 line-clamp-2 text-[12px]">
                  {activeDedupMatch.matchedCard.answerText}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => {
                setManualResolutions(prev => ({ ...prev, [dedupReviewIdx]: "merge" }));
                setDedupReviewIdx(null);
              }}
              className="border-accent/45 bg-accent-soft text-accent-text rounded-[14px] border px-4 py-3 text-left text-[13.5px] font-extrabold active:opacity-80"
            >
              {flashcardTranslator.t("dedup.resolutionMerge")}
            </button>
            <button
              type="button"
              onClick={() => {
                setManualResolutions(prev => ({ ...prev, [dedupReviewIdx]: "skip" }));
                setDedupReviewIdx(null);
              }}
              className="border-line-1 bg-surface text-ink-1 active:bg-hover rounded-[14px] border px-4 py-3 text-left text-[13.5px] font-bold"
            >
              {flashcardTranslator.t("dedup.resolutionSkip")}
            </button>
            <button
              type="button"
              onClick={() => {
                setManualResolutions(prev => ({ ...prev, [dedupReviewIdx]: "add" }));
                setDedupReviewIdx(null);
              }}
              className="border-line-1 bg-surface text-ink-2 active:bg-hover rounded-[14px] border px-4 py-3 text-left text-[13.5px] font-bold"
            >
              {flashcardTranslator.t("dedup.resolutionAddNew")}
            </button>
            <button
              type="button"
              onClick={() => {
                const target = dedupReviewIdx;
                setDedupReviewIdx(null);
                setEditing(target);
              }}
              className="text-accent-text px-4 py-2 text-center text-[13px] font-bold"
            >
              {flashcardTranslator.t("dedup.resolutionAdd")}
            </button>
          </div>
        ) : null}
      </BottomSheet>
    </div>
  );
}
