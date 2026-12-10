/**
 * 闪卡编辑 Dialog（双栏：左题面 · 右属性）。
 * 左：题型分段 → 题干（填空题可在题干里挖空）→ 补充说明（题面下方显示）→ 按题型变化的答案区 →
 *     提示（复习时点开才显示）→ 解析（翻面后显示）→ 参考资料；
 * 右：卡组 · 难度 · 标签 · 复习信息（编辑时）。
 * 新建可「保存并新建」连续录入（卡组与题型沿用上一张）；⌘↵ 保存、⌘⇧↵ 保存并新建。
 * 富文本编辑与参考资料编辑复用 components/FlashcardEditor 的子组件（与 AI 生成弹窗共用）。
 */

import { flashcardsTranslator, flashcardsErrorText, useFlashcardsI18n } from "../i18n";
import useTheme from "@/hooks/useTheme";
import type {
  Flashcard,
  FlashcardData,
  FlashcardDeck,
  FlashcardType,
  FlashcardReferenceInput,
} from "@/types";
import { Button, Dialog, DialogBody, IconButton, Loading, Menu, toast } from "@tau/ui";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { extractPlainText, isEmptyContent, textToDescendants } from "@/utils/flashcard";
import { CreditCard, MoreHorizontal, Pause, Play, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Descendant } from "slate";
import { MOD } from "../overlay";
import type { FlashcardMutations } from "../queries";

import {
  createFormReference,
  changeFormType,
  emptyForm,
  formFromCard,
  validate,
  type FormState,
} from "../editorModel";
import { CardEditorContent } from "./CardEditorContent";
import { CardEditorProperties } from "./CardEditorProperties";

export function CardEditorDialog({
  open,
  card,
  decks,
  defaultDeckId,
  now,
  mutations,
  onClose,
  onDelete,
  initialReferences,
  initialPrompt,
  onCreated,
}: {
  open: boolean;
  /** null = 新建 */
  card: Flashcard | null;
  decks: FlashcardDeck[];
  defaultDeckId: number | null;
  now: number;
  mutations: FlashcardMutations;
  onClose(): void;
  onDelete(card: Flashcard): void;
  initialReferences?: FlashcardReferenceInput[];
  initialPrompt?: Descendant[];
  onCreated?(card: Flashcard): void;
}) {
  useFlashcardsI18n();
  const { isDark } = useTheme();
  const [form, setForm] = useState<FormState | null>(null);
  const [hydratedCard, setHydratedCard] = useState<Flashcard | null>(null);
  // 富文本编辑器的 initValue 只在挂载时生效：换卡 / 连续新建时递增 key 重建
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [loadingCard, setLoadingCard] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const deckId = defaultDeckId ?? decks[0]?.id;
    const getCardFn = typeof mutations.getCard === "function" ? mutations.getCard : undefined;
    setLoadFailed(false);

    // 未水合的参考正文不能挂载编辑器，否则空值规范化会变成可保存的空正文。
    if (
      card &&
      (card.isSummary ||
        card.references.some(r => r.content === undefined && r.hasContent !== false))
    ) {
      let cancelled = false;
      setForm(null);
      setHydratedCard(null);
      setLoadingCard(true);
      void (getCardFn ? getCardFn(card.id) : Promise.reject(new Error("Missing card loader")))
        .then(full => {
          if (cancelled) return;
          if (!full) {
            toast.error(flashcardsTranslator.t("ui.thisFlashcardNoLongerExists"));
            onClose();
            return;
          }
          setHydratedCard(full);
          setForm(formFromCard(full));
          setRevision(r => r + 1);
        })
        .catch(() => {
          if (!cancelled) {
            toast.error(flashcardsTranslator.t("ui.couldNotLoadFlashcards"));
            setLoadFailed(true);
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingCard(false);
        });
      return () => {
        cancelled = true;
      };
    }

    setLoadingCard(false);
    setHydratedCard(card);
    setForm(
      card
        ? formFromCard(card)
        : deckId != null
          ? {
              ...emptyForm(deckId, "qa"),
              ...(initialPrompt?.length ? { prompt: initialPrompt } : {}),
              references: (initialReferences ?? []).map(createFormReference),
            }
          : null
    );
    setRevision(r => r + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在打开 / 换卡时初始化
  }, [open, card?.id, loadAttempt]);

  const patch = (next: Partial<FormState>) => setForm(prev => (prev ? { ...prev, ...next } : prev));
  const patchData = (next: Partial<FlashcardData>) =>
    setForm(prev => (prev ? { ...prev, data: { ...prev.data, ...next } } : prev));

  const changeType = (type: FlashcardType) =>
    setForm(prev => (prev ? changeFormType(prev, type) : prev));

  const save = async (continueNext: boolean) => {
    if (!form || saving || loadingCard || loadFailed) return;
    const error = validate(form);
    if (error) {
      toast.warning(flashcardsErrorText(error));
      return;
    }
    const data: FlashcardData =
      form.type === "single-choice" || form.type === "multiple-choice"
        ? { ...form.data, options: (form.data.options ?? []).filter(o => o.label.trim()) }
        : form.type === "qa" && form.data.reversiblePair
          ? {
              ...form.data,
              reversiblePair: {
                ...form.data.reversiblePair,
                syncOnEdit: form.syncReversibleSibling,
              },
            }
          : form.data;
    const payload = {
      type: form.type,
      prompt: form.prompt,
      detail: form.detail,
      data,
      difficulty: form.difficulty,
      tags: form.tags,
      references: form.references
        .filter(ref => ref.title?.trim())
        .map(({ formId: _formId, ...reference }) => reference),
    };
    if (
      !card &&
      form.type === "qa" &&
      form.createReversible &&
      !data.answer?.trim() &&
      (!Array.isArray(data.answerRich) || isEmptyContent(data.answerRich))
    ) {
      toast.warning(flashcardsTranslator.t("reversible.needsAnswer"));
      return;
    }
    setSaving(true);
    try {
      if (card) {
        await mutations.updateCard({ ...payload, id: card.id, deckId: form.deckId });
        if (
          form.type === "qa" &&
          form.syncReversibleSibling &&
          data.reversiblePair &&
          data.siblingGroupId &&
          typeof mutations.listSiblings === "function"
        ) {
          const siblings = await mutations.listSiblings(data.siblingGroupId).catch(() => []);
          const opposite = siblings.find(s => s.id !== card.id && s.type === "qa");
          if (opposite) {
            const swappedPrompt =
              Array.isArray(data.answerRich) && !isEmptyContent(data.answerRich)
                ? data.answerRich
                : textToDescendants(data.answer ?? "");
            const swappedAnswerText = extractPlainText(form.prompt).trim();
            await mutations.updateCard({
              id: opposite.id,
              deckId: form.deckId,
              type: "qa",
              prompt: swappedPrompt,
              detail: form.detail,
              difficulty: form.difficulty,
              tags: form.tags,
              data: {
                ...opposite.data,
                answer: swappedAnswerText,
                answerRich: form.prompt,
                hint: data.hint,
                explanation: data.explanation,
                explanationRich: data.explanationRich,
                reversiblePair: {
                  direction: opposite.data.reversiblePair?.direction ?? "reverse",
                  syncOnEdit: form.syncReversibleSibling,
                },
              },
            });
          }
        }
        toast.success(flashcardsTranslator.t("ui.changesSaved"));
        onClose();
      } else {
        const created = await mutations.createCards(
          expandFlashcardDraft(
            { ...payload, deckId: form.deckId },
            {
              splitClozeGroups: form.splitClozeGroups,
              reversible: form.createReversible,
              textToNodes: textToDescendants,
              plainText: extractPlainText,
            }
          )
        );
        const createdToast =
          created.length > 1
            ? flashcardsTranslator.t(
                form.type === "cloze" ? "blank.splitCreated" : "reversible.savedPair",
                { count: created.length }
              )
            : flashcardsTranslator.t("ui.flashcardCreated");
        created.forEach(item => onCreated?.(item));
        if (continueNext) {
          toast.success(flashcardsTranslator.t("ui.savedReadyForTheNextCard"));
          setForm({
            ...emptyForm(form.deckId, form.type),
            references: (initialReferences ?? []).map(createFormReference),
          });
          setRevision(r => r + 1);
        } else {
          toast.success(createdToast);
          onClose();
        }
      }
    } catch {
      toast.error(flashcardsTranslator.t("ui.couldNotSave"));
    } finally {
      setSaving(false);
    }
  };

  const activeCard = hydratedCard ?? card;
  const deck = form ? decks.find(d => d.id === form.deckId) : undefined;

  return (
    <Dialog
      open={open && (form !== null || loadingCard || loadFailed)}
      onOpenChange={next => !next && onClose()}
      title={
        card
          ? flashcardsTranslator.t("ui.editFlashcard")
          : flashcardsTranslator.t("ui.newFlashcard")
      }
      icon={<CreditCard />}
      subtitle={
        card
          ? flashcardsTranslator.t("editor.subtitle", { deck: deck?.name ?? "" })
          : flashcardsTranslator.t("editor.shortcuts", { mod: MOD })
      }
      width={880}
      locked={saving}
      onKeyDown={e => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void save(e.shiftKey && !card);
        }
      }}
      footer={
        <>
          {card && (
            <Menu
              trigger={
                <IconButton
                  aria-label={flashcardsTranslator.t("ui.moreActions")}
                  title={flashcardsTranslator.t("ui.moreActions")}
                  className="mr-auto"
                >
                  <MoreHorizontal size={16} strokeWidth={1.75} />
                </IconButton>
              }
            >
              <Menu.Item
                icon={
                  card.status === "suspended" ? (
                    <Play className="size-[15px]" strokeWidth={1.75} />
                  ) : (
                    <Pause className="size-[15px]" strokeWidth={1.75} />
                  )
                }
                onSelect={async () => {
                  setSaving(true);
                  try {
                    await mutations.setSuspended(card, card.status !== "suspended");
                    toast.success(
                      card.status === "suspended"
                        ? flashcardsTranslator.t("ui.reviewResumed")
                        : flashcardsTranslator.t("ui.suspendedAndRemovedFromReview")
                    );
                    onClose();
                  } catch {
                    toast.error(flashcardsTranslator.t("ui.couldNotUpdateReviewStatus"));
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {card.status === "suspended"
                  ? flashcardsTranslator.t("ui.resumeReview")
                  : flashcardsTranslator.t("ui.suspendReview")}
              </Menu.Item>
              <Menu.Item
                icon={<RotateCcw className="size-[15px]" strokeWidth={1.75} />}
                onSelect={async () => {
                  setSaving(true);
                  try {
                    const res = await mutations.resetCardProgress(card.id);
                    toast.success(flashcardsTranslator.t("ui.progressReset"), {
                      action: {
                        label: flashcardsTranslator.t("ui.undo"),
                        onClick: () => {
                          void mutations.restoreCardProgress(res.previous).catch(() => {
                            toast.error(flashcardsTranslator.t("ui.couldNotUndo"));
                          });
                        },
                      },
                    });
                    onClose();
                  } catch {
                    toast.error(flashcardsTranslator.t("ui.couldNotResetProgress"));
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {flashcardsTranslator.t("ui.resetProgress")}
              </Menu.Item>
              <Menu.Separator />
              <Menu.Item
                danger
                icon={<Trash2 className="size-[15px]" strokeWidth={1.75} />}
                onSelect={() => {
                  onClose();
                  onDelete(card);
                }}
              >
                {flashcardsTranslator.t("ui.deleteFlashcard")}
              </Menu.Item>
            </Menu>
          )}
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {flashcardsTranslator.t("ui.cancel")}
          </Button>
          {!card && (
            <Button variant="soft" onClick={() => void save(true)} disabled={saving}>
              {flashcardsTranslator.t("ui.saveAndCreateAnother")}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => void save(false)}
            disabled={loadFailed || loadingCard || !form}
            loading={saving}
            loadingText={flashcardsTranslator.t("ui.saving")}
          >
            {flashcardsTranslator.t("ui.save")}
          </Button>
        </>
      }
    >
      <DialogBody>
        {loadingCard && !form ? (
          <div className="flex min-h-[320px] items-center justify-center">
            <Loading />
          </div>
        ) : loadFailed ? (
          <div
            role="alert"
            className="flex min-h-[320px] flex-col items-center justify-center gap-3"
          >
            <p>{flashcardsTranslator.t("ui.couldNotLoadFlashcards")}</p>
            <Button variant="secondary" onClick={() => setLoadAttempt(n => n + 1)}>
              {flashcardsTranslator.t("ui.retry")}
            </Button>
          </div>
        ) : form ? (
          <div className="grid grid-cols-[minmax(0,1fr)_236px] gap-[26px]">
            <CardEditorContent
              form={form}
              revision={revision}
              isDark={isDark}
              isEditing={card !== null}
              patch={patch}
              patchData={patchData}
              changeType={changeType}
            />

            <CardEditorProperties
              key={revision}
              form={form}
              card={activeCard}
              decks={decks}
              now={now}
              patch={patch}
            />
          </div>
        ) : null}
      </DialogBody>
    </Dialog>
  );
}
