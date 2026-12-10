import { flashcardsTranslator, flashcardsCount, useFlashcardsI18n } from "../i18n";
import { useState, useEffect, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { mergeFlashcardDataPreservingSrs } from "@tau/shared/flashcard-generation";

import useConversationFlashcardStore from "@/stores/useConversationFlashcardStore";
import { useFlashcardMutations } from "../queries";
import useSettingStore from "@/stores/useSettingStore";
import useFlashcardGeneration, { GeneratedFlashcard } from "../hooks/useFlashcardGeneration";
import { useFlashcardAiDedup } from "../hooks/useFlashcardAiDedup";
import useLLMConfig from "@/hooks/useLLMConfig";
import { configureLlmAction } from "@/services/prerequisites";
import useTheme from "@/hooks/useTheme";
import DeckSelectorModal from "@/features/flashcards/components/DeckSelectorDialog";
import FlashcardGenerationModal from "@/features/flashcards/components/FlashcardGenerationDialog";
import GeneratedFlashcardEditModal from "@/features/flashcards/components/GeneratedFlashcardEditDialog";
import { importFromMarkdown } from "@/utils/markdown";
import { extractPlainText, textToDescendants } from "@/utils/flashcard";
import type { FlashcardDeck, FlashcardReferenceInput } from "@/types";

const ConversationFlashcardModal = () => {
  useFlashcardsI18n();
  const { isDark } = useTheme();

  // Store 状态
  const { isModalOpen, conversationContent, chatTitle, reset } = useConversationFlashcardStore();

  // 本地状态
  const [deckSelectorOpen, setDeckSelectorOpen] = useState(false);
  const [selectedDeck, setSelectedDeck] = useState<FlashcardDeck | null>(null);
  const [generationModalOpen, setGenerationModalOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<GeneratedFlashcard | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const saving = useRef(false);
  const saved = useRef(new Set<string>());

  // LLM 配置
  const {
    provider,
    model,
    thinkingLevel: flashcardThinkingLevel,
  } = useLLMConfig("flashcardGeneration");

  // 闪卡生成 hook
  const {
    generatedCards,
    isGenerating,
    isPending,
    error,
    startGeneration,
    stopGeneration,
    toggleCardSelection,
    selectAll,
    deselectAll,
    updateCard,
    removeCard,
    reset: resetGeneration,
  } = useFlashcardGeneration(provider, model, undefined, flashcardThinkingLevel);

  const mutations = useFlashcardMutations();
  const database = useSettingStore(state => state.setting.database.active);

  const {
    genOptions,
    dedupReady,
    setGenOptions,
    availableDecks,
    dedupMatches,
    resolutions,
    setCardResolution,
    keepOnlyNovel,
    markAllAdd,
    markAllSkip,
    resetManualResolutions,
    resetAll: resetDedup,
  } = useFlashcardAiDedup({
    open: generationModalOpen,
    database,
    selectedDeck,
    generatedCards,
    isGenerating,
  });

  const previousDatabase = useRef(database);
  useEffect(() => {
    if (previousDatabase.current === database) return;
    previousDatabase.current = database;
    resetGeneration();
    setDeckSelectorOpen(false);
    setSelectedDeck(null);
    setGenerationModalOpen(false);
    setEditingCard(null);
    setEditModalOpen(false);
    resetDedup();
    reset();
  }, [database, resetGeneration, resetDedup, reset]);

  // 当 store 被触发打开时，显示卡组选择器
  useEffect(() => {
    if (isModalOpen && conversationContent) {
      if (!provider || !model) {
        toast.error(flashcardsTranslator.t("ui.configureAFlashcardModelInSettingsFirst"), {
          action: configureLlmAction("flashcardGeneration"),
        });
        reset();
        return;
      }
      setDeckSelectorOpen(true);
    }
  }, [isModalOpen, conversationContent, provider, model, reset]);

  const handleDeckSelect = useMemoizedFn((deck: FlashcardDeck) => {
    setSelectedDeck(deck);
    setDeckSelectorOpen(false);
    resetManualResolutions();
    setGenerationModalOpen(true);

    if (conversationContent) {
      const descendants = importFromMarkdown(conversationContent);
      startGeneration(descendants, genOptions);
    }
  });

  const handleSelectDeckInline = useMemoizedFn((deckId: number) => {
    const found = availableDecks.find(d => d.id === deckId);
    if (found) {
      setSelectedDeck(found);
      resetManualResolutions();
    }
  });

  const handleRegenerate = useMemoizedFn(() => {
    if (saving.current || !conversationContent) return;
    resetManualResolutions();
    saved.current.clear();
    startGeneration(importFromMarkdown(conversationContent), genOptions);
  });

  const handleToggleCard = useMemoizedFn((cardId: string) => {
    const current = resolutions[cardId] ?? "add";
    setCardResolution(cardId, current === "skip" ? "add" : "skip");
    toggleCardSelection(cardId);
  });

  const handleSelectAll = useMemoizedFn(() => {
    markAllAdd();
    selectAll();
  });

  const handleDeselectAll = useMemoizedFn(() => {
    markAllSkip();
    deselectAll();
  });

  const handleDeckSelectorCancel = useMemoizedFn(() => {
    setDeckSelectorOpen(false);
    reset();
  });

  // 确认 AI 生成的闪卡（支持分组 Cloze 拆分、双向联卡与保 FSRS 进度合并更新）
  const handleConfirmGeneration = useMemoizedFn(async () => {
    if (!selectedDeck || saving.current || !dedupReady) return;

    const activeCards = generatedCards.filter(c => {
      if (saved.current.has(c.id)) return false;
      const res = resolutions[c.id] ?? (c.selected ? "add" : "skip");
      return res === "add" || res === "merge";
    });
    if (activeCards.length === 0) {
      toast.warning(flashcardsTranslator.t("ui.selectAtLeastOneFlashcard"));
      return;
    }

    saving.current = true;
    setIsSaving(true);
    try {
      const reference: FlashcardReferenceInput = {
        refType: "custom",
        title: `对话: ${chatTitle || "未命名对话"}`,
        customContent: conversationContent ? importFromMarkdown(conversationContent) : [],
      };

      let addedCount = 0;
      let mergedCount = 0;
      let handledCount = 0;

      for (const card of activeCards) {
        if (useSettingStore.getState().setting.database.active !== database) return;
        const resolution = resolutions[card.id] ?? "add";
        const match = dedupMatches[card.id];
        try {
          if (
            resolution === "merge" &&
            match?.matchedCard &&
            typeof mutations.getCard === "function" &&
            typeof mutations.updateCard === "function"
          ) {
            const fullExisting = await mutations.getCard(match.matchedCard.id);
            if (fullExisting) {
              const merged = mergeFlashcardDataPreservingSrs(
                fullExisting.data as Record<string, unknown>,
                card.data as Record<string, unknown>,
                fullExisting.tags,
                card.tags
              );
              await mutations.updateCard({
                id: fullExisting.id,
                data: merged.data,
                tags: merged.tags,
              });
              mergedCount++;
              handledCount++;
              saved.current.add(card.id);
              removeCard(card.id);
              continue;
            }
          }

          const created = await mutations.createCards(
            expandFlashcardDraft(
              {
                deckId: selectedDeck.id,
                type: card.type,
                prompt: card.prompt,
                detail: card.detail,
                difficulty: card.difficulty,
                tags: card.tags,
                data: card.data,
                references: [reference],
              },
              {
                reversible: card.reversible,
                textToNodes: textToDescendants,
                plainText: extractPlainText,
              }
            )
          );
          saved.current.add(card.id);
          removeCard(card.id);
          handledCount++;
          addedCount += created.length;
        } catch (err) {
          console.error("创建闪卡失败:", err);
        }
      }

      if (useSettingStore.getState().setting.database.active !== database) return;
      if (handledCount !== activeCards.length) {
        toast.error(flashcardsCount("creation.partial", addedCount + mergedCount));
        return;
      }
      if (mergedCount > 0) {
        toast.success(
          flashcardsTranslator.t("generation.savedWithMerge", {
            added: addedCount,
            merged: mergedCount,
          })
        );
      } else {
        toast.success(flashcardsCount("creation.saved", addedCount));
      }
      handleCloseAll();
    } catch (err) {
      toast.error(flashcardsTranslator.t("ui.couldNotCreateFlashcards"));
      console.error(err);
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  });

  const handleCancelGeneration = useMemoizedFn(() => {
    if (saving.current) return;
    stopGeneration();
    handleCloseAll();
  });

  const handleCloseAll = useMemoizedFn(() => {
    setGenerationModalOpen(false);
    setDeckSelectorOpen(false);
    setSelectedDeck(null);
    setEditingCard(null);
    setEditModalOpen(false);
    resetDedup();
    saved.current.clear();
    resetGeneration();
    reset();
  });

  // 更换卡组
  const handleChangeDeck = useMemoizedFn(() => {
    if (saving.current) return;
    setGenerationModalOpen(false);
    resetGeneration();
    setDeckSelectorOpen(true);
  });

  // 编辑生成的闪卡
  const handleEditCard = useMemoizedFn((card: GeneratedFlashcard) => {
    setEditingCard(card);
    setEditModalOpen(true);
  });

  const handleSaveCard = useMemoizedFn(
    (updates: Partial<Omit<GeneratedFlashcard, "id" | "selected">>) => {
      if (!editingCard) return;
      updateCard(editingCard.id, updates);
      setEditModalOpen(false);
      setEditingCard(null);
      toast.success(flashcardsTranslator.t("ui.flashcardUpdated"));
    }
  );

  const handleCancelEdit = useMemoizedFn(() => {
    setEditModalOpen(false);
    setEditingCard(null);
  });

  return (
    <>
      {/* 卡组选择弹窗 */}
      <DeckSelectorModal
        open={deckSelectorOpen}
        onCancel={handleDeckSelectorCancel}
        onSelect={handleDeckSelect}
        title={flashcardsTranslator.t("ui.chooseDeck")}
        subtitle={flashcardsTranslator.t("ui.chooseADeckToSaveTheFlashcards")}
      />

      {/* 闪卡生成弹窗 */}
      <FlashcardGenerationModal
        open={generationModalOpen}
        onCancel={handleCancelGeneration}
        isGenerating={isGenerating}
        isPending={isPending}
        error={error}
        generatedCards={generatedCards}
        selectedDeck={selectedDeck}
        decks={availableDecks}
        onSelectDeck={handleSelectDeckInline}
        genOptions={genOptions}
        onChangeGenOptions={setGenOptions}
        onRegenerate={handleRegenerate}
        dedupMatches={dedupMatches}
        resolutions={resolutions}
        onSetResolution={setCardResolution}
        onKeepOnlyNovel={keepOnlyNovel}
        onToggleCard={handleToggleCard}
        onSelectAll={handleSelectAll}
        onDeselectAll={handleDeselectAll}
        onConfirm={() => void handleConfirmGeneration()}
        onChangeDeck={handleChangeDeck}
        onEditCard={handleEditCard}
        isSaving={isSaving}
        dedupReady={dedupReady}
      />

      {/* 编辑闪卡弹窗 */}
      <GeneratedFlashcardEditModal
        open={editModalOpen}
        card={editingCard}
        onSave={handleSaveCard}
        onCancel={handleCancelEdit}
        isDark={isDark}
      />
    </>
  );
};

export default ConversationFlashcardModal;
