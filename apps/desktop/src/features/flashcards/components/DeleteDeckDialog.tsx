import { flashcardsTranslator, flashcardsCount, useFlashcardsI18n } from "../i18n";
import type { FlashcardDeck } from "@/types";
import { ConfirmDialog, toast } from "@tau/ui";
import type { FlashcardMutations } from "../queries";

export function DeleteDeckDialog({
  deck,
  cardCount,
  childDeckCount = 0,
  mutations,
  onClose,
  onDeleted,
}: {
  deck: FlashcardDeck | null;
  cardCount: number;
  childDeckCount?: number;
  mutations: FlashcardMutations;
  onClose(): void;
  onDeleted(deck: FlashcardDeck): void;
}) {
  useFlashcardsI18n();
  const baseImpact = flashcardsCount("deck.deleteCards", cardCount);
  const impact =
    childDeckCount > 0
      ? `${baseImpact} · ${flashcardsTranslator.t("deck.deleteChildPromote", { count: childDeckCount })}`
      : baseImpact;
  return (
    <ConfirmDialog
      open={deck !== null}
      onOpenChange={next => !next && onClose()}
      title={flashcardsTranslator.t("ui.deleteDeck")}
      context={deck?.name}
      description={flashcardsTranslator.t("ui.flashcardsInThisDeckWillAlsoBePermanentlyDeleted")}
      impact={impact}
      confirmText={flashcardsTranslator.t("ui.delete")}
      danger
      onConfirm={async () => {
        if (!deck) return;
        try {
          await mutations.deleteDeck(deck.id);
          toast.success(flashcardsTranslator.t("deck.deleted", { name: deck.name }));
          onDeleted(deck);
        } catch {
          toast.error(flashcardsTranslator.t("ui.couldNotDelete"));
        }
        onClose();
      }}
    />
  );
}
