import { flashcardsTranslator, useFlashcardsI18n } from "../i18n";
import ReferenceEditor from "@/components/FlashcardEditor/components/ReferenceEditor";
import RichTextEditor from "@/components/FlashcardEditor/components/RichTextEditor";
import type { FlashcardData, FlashcardType } from "@/types";
import { extractPlainText, isEmptyContent, textToDescendants } from "@/utils/flashcard";
import { Input, Segmented, Switch } from "@tau/ui";
import { extractClozeGroupsFromNodes } from "@tau/shared/flashcard-cloze";
import { ArrowLeftRight, Layers } from "lucide-react";
import { TYPE_MESSAGE, TYPE_ORDER } from "../model";
import { TYPE_ICON } from "../typeIcons";

import { createFormReference, type FormState } from "../editorModel";
import { AnswerFields } from "./AnswerFields";
import { Field } from "./Field";

export function CardEditorContent({
  form,
  revision,
  isDark,
  isEditing = false,
  patch,
  patchData,
  changeType,
}: {
  form: FormState;
  revision: number;
  isDark: boolean;
  isEditing?: boolean;
  patch(next: Partial<FormState>): void;
  patchData(next: Partial<FlashcardData>): void;
  changeType(type: FlashcardType): void;
}) {
  useFlashcardsI18n();
  const clozeGroups = form.type === "cloze" ? extractClozeGroupsFromNodes(form.prompt) : [];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          size="sm"
          label={flashcardsTranslator.t("ui.questionType")}
          value={form.type}
          onValueChange={(v: FlashcardType) => changeType(v)}
          className="self-start"
        >
          {TYPE_ORDER.map(type => (
            <Segmented.Item
              key={type}
              value={type}
              icon={TYPE_ICON[type]}
              label={flashcardsTranslator.t(TYPE_MESSAGE[type])}
            />
          ))}
        </Segmented>
        {isEditing && form.type === "cloze" && form.data.clozeGroup != null && (
          <span className="bg-accent-soft text-accent-text inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium">
            <Layers className="size-3" strokeWidth={1.75} />
            {flashcardsTranslator.t("blank.groupBadge", { group: form.data.clozeGroup })}
          </span>
        )}
        {isEditing && form.type === "qa" && form.data.reversiblePair && (
          <span className="bg-accent-soft text-accent-text inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium">
            <ArrowLeftRight className="size-3" strokeWidth={1.75} />
            {form.data.reversiblePair.direction === "reverse"
              ? flashcardsTranslator.t("reversible.reverseBadge")
              : flashcardsTranslator.t("reversible.forwardBadge")}
          </span>
        )}
      </div>

      <Field
        label={flashcardsTranslator.t("ui.prompt")}
        aux={
          form.type === "cloze"
            ? flashcardsTranslator.t("ui.selectTextAndMarkItAsABlankInThe")
            : undefined
        }
      >
        <RichTextEditor
          key={`prompt-${revision}-${form.type === "cloze"}`}
          initialValue={form.prompt}
          onChange={value => patch({ prompt: value?.length ? value : textToDescendants("") })}
          allowBlanks={form.type === "cloze"}
          isDark={isDark}
          placeholder={
            form.type === "qa"
              ? flashcardsTranslator.t("ui.aQuestionOrTermToRemember")
              : flashcardsTranslator.t("ui.questionContent")
          }
          minHeight="84px"
        />
      </Field>

      <Field
        label={flashcardsTranslator.t("ui.additionalDetails")}
        aux={flashcardsTranslator.t("ui.optionalShownBelowThePromptDuringReview")}
      >
        <RichTextEditor
          key={`detail-${revision}`}
          initialValue={form.detail}
          onChange={value => patch({ detail: value?.length ? value : textToDescendants("") })}
          isDark={isDark}
          placeholder={flashcardsTranslator.t("ui.backgroundOrConstraints")}
          minHeight="56px"
        />
      </Field>

      <AnswerFields form={form} revision={revision} isDark={isDark} patchData={patchData} />

      {!isEditing && form.type === "cloze" && clozeGroups.length > 1 && (
        <div className="border-line-1 flex items-center justify-between gap-3 rounded-[10px] border px-3 py-2">
          <div className="min-w-0">
            <div className="text-ink-1 text-[12.5px] font-medium">
              {flashcardsTranslator.t("blank.splitLabel", {
                count: clozeGroups.length,
                groups: clozeGroups.map(g => `c${g}`).join(" / "),
              })}
            </div>
            <div className="text-ink-3 text-[11.5px]">
              {flashcardsTranslator.t("blank.splitHint")}
            </div>
          </div>
          <Switch
            size="sm"
            checked={form.splitClozeGroups}
            onCheckedChange={checked => patch({ splitClozeGroups: checked })}
          />
        </div>
      )}

      {!isEditing && form.type === "qa" && (
        <div className="border-line-1 flex items-center justify-between gap-3 rounded-[10px] border px-3 py-2">
          <div className="min-w-0">
            <div className="text-ink-1 text-[12.5px] font-medium">
              {flashcardsTranslator.t("reversible.createLabel")}
            </div>
            <div className="text-ink-3 text-[11.5px]">
              {flashcardsTranslator.t("reversible.createHint")}
            </div>
          </div>
          <Switch
            size="sm"
            checked={form.createReversible}
            onCheckedChange={checked => patch({ createReversible: checked })}
          />
        </div>
      )}

      {isEditing && form.type === "qa" && form.data.reversiblePair && form.data.siblingGroupId && (
        <div className="border-line-1 flex items-center justify-between gap-3 rounded-[10px] border px-3 py-2">
          <div className="min-w-0">
            <div className="text-ink-1 text-[12.5px] font-medium">
              {flashcardsTranslator.t("reversible.syncLabel")}
            </div>
            <div className="text-ink-3 text-[11.5px]">
              {flashcardsTranslator.t("reversible.syncHint")}
            </div>
          </div>
          <Switch
            size="sm"
            checked={form.syncReversibleSibling}
            onCheckedChange={checked => patch({ syncReversibleSibling: checked })}
          />
        </div>
      )}

      <Field
        label={flashcardsTranslator.t("ui.hint")}
        aux={flashcardsTranslator.t("ui.optionalShownOnRequestDuringReview")}
      >
        <Input
          value={form.data.hint ?? ""}
          onChange={e => patchData({ hint: e.target.value })}
          placeholder={flashcardsTranslator.t("ui.aShortClue")}
        />
      </Field>

      <Field
        label={flashcardsTranslator.t("ui.explanation")}
        aux={flashcardsTranslator.t("ui.optionalShownAfterRevealingTheAnswer")}
      >
        <RichTextEditor
          key={`explanation-${revision}`}
          initialValue={
            Array.isArray(form.data.explanationRich) && form.data.explanationRich.length > 0
              ? form.data.explanationRich
              : textToDescendants(form.data.explanation ?? "")
          }
          allowBlanks={false}
          isDark={isDark}
          placeholder={flashcardsTranslator.t("ui.whyIsThisTheAnswer")}
          minHeight="72px"
          onChange={value => {
            const empty = isEmptyContent(value);
            patchData({
              explanationRich: empty ? undefined : value,
              explanation: empty ? "" : extractPlainText(value).trim(),
            });
          }}
        />
      </Field>

      <Field
        label={flashcardsTranslator.t("ui.references")}
        aux={flashcardsTranslator.t("ui.expandAfterRevealingTheAnswer")}
        action={
          <button
            type="button"
            className="text-accent-text text-[12px] font-medium"
            onClick={() =>
              patch({
                references: [
                  ...form.references,
                  createFormReference({
                    refType: "content",
                    title: "",
                    contentId: undefined,
                    customContent: undefined,
                  }),
                ],
              })
            }
          >
            {flashcardsTranslator.t("ui.add")}
          </button>
        }
      >
        {form.references.length === 0 ? (
          <p className="text-ink-3 text-[12px]">{flashcardsTranslator.t("ui.noReferencesYet")}</p>
        ) : (
          <div className="space-y-4">
            {form.references.map((ref, i) => (
              <ReferenceEditor
                key={`${revision}-${ref.formId}`}
                reference={ref}
                isDark={isDark}
                onChange={next =>
                  patch({
                    references: form.references.map((r, j) =>
                      j === i ? { ...next, formId: ref.formId } : r
                    ),
                  })
                }
                onRemove={() => patch({ references: form.references.filter((_, j) => j !== i) })}
              />
            ))}
          </div>
        )}
      </Field>
    </div>
  );
}
