import {
  flashcardsTranslator,
  flashcardsCount,
  flashcardsDisplayContext,
  useFlashcardsI18n,
  type FlashcardsMessageKey,
} from "../i18n";
import { dueText } from "../format";
import { extractCardSrs } from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardDeck, FlashcardDifficulty } from "@/types";
import { Segmented, Select, type SelectOption } from "@tau/ui";
import { useMemo } from "react";
import AddTag from "@/components/AddTag";
import { flattenDeckTree } from "../deckTree";
import { STATUS_MESSAGE, resumedStatus } from "../model";
import { DeckMark, StatusDot } from "./FlashcardBits";

import type { FormState } from "../editorModel";
import { Field } from "./Field";

const DIFFICULTY: [FlashcardDifficulty, FlashcardsMessageKey][] = [
  ["foundation", "ui.foundation"],
  ["standard", "ui.standard"],
  ["advanced", "ui.advanced"],
];

export function CardEditorProperties({
  form,
  card,
  decks,
  now,
  patch,
}: {
  form: FormState;
  card: Flashcard | null;
  decks: FlashcardDeck[];
  now: number;
  patch(next: Partial<FormState>): void;
}) {
  useFlashcardsI18n();
  const deckOptions = useMemo<SelectOption<string>[]>(
    () =>
      flattenDeckTree(decks).map(item => ({
        value: String(item.deck.id),
        searchText: item.path,
        label: (
          <span className="flex min-w-0 items-center gap-2">
            <DeckMark deck={item.deck} size="xs" />
            <span className="truncate">{item.path}</span>
          </span>
        ),
      })),
    [decks]
  );
  return (
    <div className="flex flex-col gap-4">
      <Field label={flashcardsTranslator.t("ui.deck")}>
        <Select
          size="sm"
          searchable={deckOptions.length > 6}
          placeholder={flashcardsTranslator.t("ui.chooseDeck")}
          options={deckOptions}
          value={form.deckId != null ? String(form.deckId) : null}
          onValueChange={val => patch({ deckId: Number(val) })}
          className="w-full"
        />
      </Field>

      <Field label={flashcardsTranslator.t("ui.difficulty")}>
        <Segmented
          size="sm"
          label={flashcardsTranslator.t("ui.difficulty")}
          value={form.difficulty}
          onValueChange={(v: FlashcardDifficulty) => patch({ difficulty: v })}
        >
          {DIFFICULTY.map(([value, label]) => (
            <Segmented.Item key={value} value={value} label={flashcardsTranslator.t(label)} />
          ))}
        </Segmented>
      </Field>

      <Field label={flashcardsTranslator.t("ui.tags")}>
        <AddTag
          tags={form.tags}
          addTag={tag => patch({ tags: [...form.tags, tag] })}
          removeTag={tag => patch({ tags: form.tags.filter(t => t !== tag) })}
          editTag={(oldTag, newTag) =>
            patch({ tags: form.tags.map(t => (t === oldTag ? newTag : t)) })
          }
        />
      </Field>

      {card && (
        <Field label={flashcardsTranslator.t("ui.reviewInformation")}>
          <dl className="text-ink-2 grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1 text-[12px]">
            <dt className="text-ink-3">{flashcardsTranslator.t("ui.status")}</dt>
            <dd>
              <StatusDot status={card.status} />
            </dd>
            <dt className="text-ink-3">{flashcardsTranslator.t("ui.nextReview")}</dt>
            <dd>{dueText(card, now, flashcardsDisplayContext()).text}</dd>
            <dt className="text-ink-3">{flashcardsTranslator.t("ui.reviewed")}</dt>
            <dd className="tabular-nums">
              {flashcardsTranslator.t("stats.stability", {
                reviews: flashcardsCount("count.reviews", card.reviewCount),
                days:
                  card.memoryStability == null
                    ? "—"
                    : flashcardsTranslator.t("span.days", {
                        count: card.memoryStability,
                        amount: card.memoryStability.toLocaleString(
                          flashcardsDisplayContext().locale,
                          { minimumFractionDigits: 1, maximumFractionDigits: 1 }
                        ),
                      }),
              })}
            </dd>
            <dt className="text-ink-3">{flashcardsTranslator.t("ui.difficultyScore")}</dt>
            <dd className="tabular-nums">
              {card.memoryDifficulty == null ? "—" : `${card.memoryDifficulty.toFixed(1)} / 10`}
            </dd>
            <dt className="text-ink-3">{flashcardsTranslator.t("ui.lapsesCount")}</dt>
            <dd className="tabular-nums">
              {flashcardsCount("count.reviews", extractCardSrs(card.data).lapses)}
            </dd>
          </dl>
          {card.status === "suspended" && (
            <p className="text-ink-3 text-[11.5px]">
              {flashcardsTranslator.t("stats.resumedStatus", {
                status: flashcardsTranslator.t(STATUS_MESSAGE[resumedStatus(card)]),
              })}
            </p>
          )}
        </Field>
      )}
    </div>
  );
}
