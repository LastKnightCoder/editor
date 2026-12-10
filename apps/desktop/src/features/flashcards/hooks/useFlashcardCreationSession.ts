import { flashcardsTranslator, flashcardsCount } from "../i18n";
import { useState, useEffect, useRef } from "react";
import { useMemoizedFn } from "ahooks";
import { configureLlmAction } from "@/services/prerequisites";
import { Descendant } from "slate";

import { toast } from "@tau/ui";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { mergeFlashcardDataPreservingSrs } from "@tau/shared/flashcard-generation";
import { type FlashcardSourceAnchor } from "@tau/shared/flashcard-source-anchor";
import { extractPlainText, textToDescendants } from "@/utils/flashcard";

import useLLMConfig from "@/hooks/useLLMConfig";
import useFlashcardGeneration, { GeneratedFlashcard } from "./useFlashcardGeneration";
import { useFlashcardAiDedup } from "./useFlashcardAiDedup";
import { useFlashcardMutations } from "../queries";
import useSettingStore from "@/stores/useSettingStore";
import type { Flashcard, FlashcardDeck, FlashcardReferenceInput } from "@/types";
import type { FlashcardGenerator } from "@/services/flashcard-creation";

interface UseFlashcardCreationOptions {
  mode: "manual" | "ai";
  getContent: () => Descendant[];
  getReferences: () => FlashcardReferenceInput[];
  getSourceAnchor?: () => FlashcardSourceAnchor | undefined;
  onCreated(card: Flashcard): void;
  onFinish(completed: boolean): void;
  assertActive(): void;
  generate?: FlashcardGenerator;
}

export default function useFlashcardCreation(options: UseFlashcardCreationOptions) {
  const { getContent, getReferences, onCreated, onFinish } = options;
  const saving = useRef(false);
  const saved = useRef(new Set<string>());
  const [isSaving, setIsSaving] = useState(false);

  // 状态
  const [deckSelectorOpen, setDeckSelectorOpen] = useState(false);
  const [selectedDeck, setSelectedDeck] = useState<FlashcardDeck | null>(null);
  const [flashcardEditorOpen, setFlashcardEditorOpen] = useState(false);
  const [aiGenerationModalOpen, setAiGenerationModalOpen] = useState(false);
  const [editingGeneratedCard, setEditingGeneratedCard] = useState<GeneratedFlashcard | null>(null);
  const [generatedCardEditModalOpen, setGeneratedCardEditModalOpen] = useState(false);

  // LLM 配置
  const {
    provider: flashcardLLMProviderSetting,
    model: flashcardLLMModelSetting,
    thinkingLevel: flashcardThinkingLevel,
  } = useLLMConfig("flashcardGeneration");

  // 闪卡生成 hook
  const {
    generatedCards,
    isGenerating,
    isPending: isGenerationPending,
    error: generationError,
    startGeneration,
    stopGeneration,
    toggleCardSelection,
    selectAll,
    deselectAll,
    removeCard,
    updateCard,
    reset: resetGeneration,
  } = useFlashcardGeneration(
    flashcardLLMProviderSetting,
    flashcardLLMModelSetting,
    options.generate,
    flashcardThinkingLevel
  );

  const mutations = useFlashcardMutations();
  const database = useSettingStore(state => state.setting.database.active);

  // AI 制卡可控参数与词面、语义去重状态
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
    open: aiGenerationModalOpen,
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
    setFlashcardEditorOpen(false);
    setAiGenerationModalOpen(false);
    setEditingGeneratedCard(null);
    setGeneratedCardEditModalOpen(false);
    resetDedup();
  }, [database, resetGeneration, resetDedup]);

  const handleToggleCardSelection = useMemoizedFn((cardId: string) => {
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

  const regenerate = useMemoizedFn(() => {
    if (saving.current) return;
    resetManualResolutions();
    saved.current.clear();
    startGeneration(getContent(), genOptions);
  });

  const selectDeckInline = useMemoizedFn((deckId: number) => {
    const found = availableDecks.find(d => d.id === deckId);
    if (found) {
      setSelectedDeck(found);
      resetManualResolutions();
    }
  });

  const openManualFlashcard = useMemoizedFn(() => {
    setDeckSelectorOpen(true);
  });

  const openAiFlashcard = useMemoizedFn(() => {
    if (!options.generate && (!flashcardLLMProviderSetting || !flashcardLLMModelSetting)) {
      toast.error(flashcardsTranslator.t("ui.configureAFlashcardModelInSettingsFirst"), {
        action: configureLlmAction("flashcardGeneration"),
      });
      onFinish(false);
      return;
    }
    setDeckSelectorOpen(true);
  });

  const handleDeckSelect = useMemoizedFn((deck: FlashcardDeck) => {
    setSelectedDeck(deck);
    setDeckSelectorOpen(false);

    if (options.mode === "manual") {
      setFlashcardEditorOpen(true);
    } else {
      resetManualResolutions();
      setAiGenerationModalOpen(true);
      startGeneration(getContent(), genOptions);
    }
  });

  // 确认 AI 生成的闪卡（支持新增、分组 Cloze 拆卡、双向联卡、以及保 FSRS 进度合并更新）
  const handleConfirmAiGeneration = useMemoizedFn(async () => {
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
      const references = getReferences();
      const sourceAnchor = options.getSourceAnchor?.();
      let addedCount = 0;
      let mergedCount = 0;
      let handledCount = 0;

      for (const card of activeCards) {
        options.assertActive();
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
              const updated = await mutations.updateCard({
                id: fullExisting.id,
                data: merged.data,
                tags: merged.tags,
              });
              onCreated(updated);
              saved.current.add(card.id);
              removeCard(card.id);
              mergedCount++;
              handledCount++;
              continue;
            }
          }

          const baseCardData = sourceAnchor
            ? { ...card.data, sourceAnchor: card.data.sourceAnchor ?? sourceAnchor }
            : card.data;
          const created = await mutations.createCards(
            expandFlashcardDraft(
              {
                deckId: selectedDeck.id,
                type: card.type,
                prompt: card.prompt,
                detail: card.detail,
                difficulty: card.difficulty,
                tags: card.tags,
                data: baseCardData,
                references: references,
              },
              {
                reversible: card.reversible,
                textToNodes: textToDescendants,
                plainText: extractPlainText,
              }
            )
          );
          created.forEach(onCreated);
          addedCount += created.length;
          saved.current.add(card.id);
          removeCard(card.id);
          handledCount++;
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
      setAiGenerationModalOpen(false);
      resetGeneration();
      setSelectedDeck(null);
      resetManualResolutions();
      onFinish(true);
    } catch (err) {
      toast.error(flashcardsTranslator.t("ui.couldNotCreateFlashcards"));
      console.error(err);
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  });

  const handleCancelAiGeneration = useMemoizedFn(() => {
    if (saving.current) return;
    stopGeneration();
    resetGeneration();
    setAiGenerationModalOpen(false);
    setSelectedDeck(null);
    resetManualResolutions();
    onFinish(false);
  });

  // 编辑 AI 生成的闪卡
  const handleEditGeneratedCard = useMemoizedFn((card: GeneratedFlashcard) => {
    setEditingGeneratedCard(card);
    setGeneratedCardEditModalOpen(true);
  });

  const handleSaveGeneratedCard = useMemoizedFn(
    (updates: Partial<Omit<GeneratedFlashcard, "id" | "selected">>) => {
      if (!editingGeneratedCard) return;
      updateCard(editingGeneratedCard.id, updates);
      setGeneratedCardEditModalOpen(false);
      setEditingGeneratedCard(null);
      toast.success(flashcardsTranslator.t("ui.flashcardUpdated"));
    }
  );

  const closeFlashcardEditor = useMemoizedFn(() => {
    setFlashcardEditorOpen(false);
    setSelectedDeck(null);
    onFinish(true);
  });

  const closeDeckSelector = useMemoizedFn(() => {
    setDeckSelectorOpen(false);
  });

  const closeGeneratedCardEditModal = useMemoizedFn(() => {
    setGeneratedCardEditModalOpen(false);
    setEditingGeneratedCard(null);
  });

  // 更换卡组
  const changeDeck = useMemoizedFn(() => {
    if (saving.current) return;
    setAiGenerationModalOpen(false);
    resetGeneration();
    setDeckSelectorOpen(true);
  });

  return {
    // 状态
    deckSelectorOpen,
    selectedDeck,
    availableDecks,
    flashcardEditorOpen,
    aiGenerationModalOpen,
    editingGeneratedCard,
    generatedCardEditModalOpen,

    // AI 生成与去重相关
    generatedCards,
    isGenerating,
    isGenerationPending,
    generationError,
    genOptions,
    dedupReady,
    dedupMatches,
    resolutions,

    // 方法
    isSaving,
    openManualFlashcard,
    openAiFlashcard,
    handleDeckSelect,
    selectDeckInline,
    setGenOptions,
    regenerate,
    setCardResolution,
    keepOnlyNovel,
    handleConfirmAiGeneration,
    handleCancelAiGeneration,
    handleEditGeneratedCard,
    handleSaveGeneratedCard,
    toggleCardSelection: handleToggleCardSelection,
    selectAll: handleSelectAll,
    deselectAll: handleDeselectAll,
    closeFlashcardEditor,
    closeDeckSelector,
    closeGeneratedCardEditModal,
    changeDeck,
  };
}
