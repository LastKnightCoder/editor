import { flashcardsTranslator } from "../i18n";
import { isCardBuried } from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardDeck } from "@/types";
import { Menu, toast } from "@tau/ui";
import {
  ArrowRightLeft,
  CalendarClock,
  EyeOff,
  FolderPlus,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { flattenDeckTree } from "../deckTree";
import type { FlashcardMutations } from "../queries";
import { DeckMark } from "./FlashcardBits";

interface DeckMenuActions {
  canCreateSubDeck?: boolean;
  onEdit(deck: FlashcardDeck): void;
  onAddCard(deckId: number): void;
  onCreateSubDeck?(parentId: number): void;
  onDelete(deck: FlashcardDeck): void;
}

interface CardMenuActions {
  decks: FlashcardDeck[];
  now: number;
  mutations: Pick<FlashcardMutations, "moveToDeck" | "setSuspended">;
  onEdit(card: Flashcard): void;
  onBury?(card: Flashcard): void;
  onUnbury?(card: Flashcard): void;
  onReschedule?(card: Flashcard): void;
  onDelete(card: Flashcard): void;
}

const menuIcon = "size-[15px]";

// Menu 需要直接读取子项声明，使用渲染函数保留键盘导航与类型搜索。
export const renderDeckMenu = (
  target: FlashcardDeck,
  { canCreateSubDeck, onEdit, onAddCard, onCreateSubDeck, onDelete }: DeckMenuActions
) => (
  <>
    <Menu.Item
      icon={<Pencil className={menuIcon} strokeWidth={1.75} />}
      onSelect={() => onEdit(target)}
    >
      {flashcardsTranslator.t("ui.editDeck")}
    </Menu.Item>
    <Menu.Item
      icon={<Plus className={menuIcon} strokeWidth={1.75} />}
      onSelect={() => onAddCard(target.id)}
    >
      {flashcardsTranslator.t("ui.createAFlashcardInThisDeck")}
    </Menu.Item>
    {canCreateSubDeck && onCreateSubDeck && (
      <Menu.Item
        icon={<FolderPlus className={menuIcon} strokeWidth={1.75} />}
        onSelect={() => onCreateSubDeck(target.id)}
      >
        {flashcardsTranslator.t("ui.createSubDeck")}
      </Menu.Item>
    )}
    <Menu.Separator />
    <Menu.Item
      danger
      icon={<Trash2 className={menuIcon} strokeWidth={1.75} />}
      onSelect={() => onDelete(target)}
    >
      {flashcardsTranslator.t("ui.deleteDeck")}
    </Menu.Item>
  </>
);

export const renderCardMenu = (
  card: Flashcard,
  { decks, now, mutations, onEdit, onBury, onUnbury, onReschedule, onDelete }: CardMenuActions
) => {
  const buried = isCardBuried(card, now);
  const flatDecks = flattenDeckTree(decks).filter(d => d.deck.id !== card.deckId);
  return (
    <>
      <Menu.Item
        icon={<Pencil className={menuIcon} strokeWidth={1.75} />}
        kbd="⏎"
        onSelect={() => onEdit(card)}
      >
        {flashcardsTranslator.t("ui.edit")}
      </Menu.Item>
      {buried && onUnbury ? (
        <Menu.Item
          icon={<RotateCcw className={menuIcon} strokeWidth={1.75} />}
          onSelect={() => onUnbury(card)}
        >
          {flashcardsTranslator.t("ui.unbury")}
        </Menu.Item>
      ) : (
        card.status !== "suspended" &&
        onBury && (
          <Menu.Item
            icon={<EyeOff className={menuIcon} strokeWidth={1.75} />}
            onSelect={() => onBury(card)}
          >
            {flashcardsTranslator.t("ui.buryCard")}
          </Menu.Item>
        )
      )}
      {onReschedule && (
        <Menu.Item
          icon={<CalendarClock className={menuIcon} strokeWidth={1.75} />}
          onSelect={() => onReschedule(card)}
        >
          {flashcardsTranslator.t("ui.reschedule")}
        </Menu.Item>
      )}
      <Menu.Item
        icon={
          card.status === "suspended" ? (
            <Play className={menuIcon} strokeWidth={1.75} />
          ) : (
            <Pause className={menuIcon} strokeWidth={1.75} />
          )
        }
        onSelect={() =>
          void mutations
            .setSuspended(card, card.status !== "suspended")
            .catch(() => toast.error(flashcardsTranslator.t("ui.couldNotUpdateReviewStatus")))
        }
      >
        {card.status === "suspended"
          ? flashcardsTranslator.t("ui.resumeReview")
          : flashcardsTranslator.t("ui.suspendReview")}
      </Menu.Item>
      {flatDecks.length > 0 && (
        <Menu.Submenu
          label={flashcardsTranslator.t("ui.moveToDeck")}
          icon={<ArrowRightLeft className={menuIcon} strokeWidth={1.75} />}
        >
          {flatDecks.map(({ deck: d, path }) => (
            <Menu.Item
              key={d.id}
              icon={<DeckMark deck={d} size="xs" />}
              onSelect={async () => {
                const from = card.deckId;
                try {
                  await mutations.moveToDeck(card, d.id);
                  toast.success(flashcardsTranslator.t("deck.moved", { name: path }), {
                    action: {
                      label: flashcardsTranslator.t("ui.undo"),
                      onClick: () =>
                        void mutations
                          .moveToDeck({ ...card, deckId: d.id }, from)
                          .catch(() => toast.error(flashcardsTranslator.t("ui.couldNotUndoMove"))),
                    },
                  });
                } catch {
                  toast.error(flashcardsTranslator.t("ui.couldNotMove"));
                }
              }}
            >
              {path}
            </Menu.Item>
          ))}
        </Menu.Submenu>
      )}
      <Menu.Separator />
      <Menu.Item
        danger
        icon={<Trash2 className={menuIcon} strokeWidth={1.75} />}
        onSelect={() => onDelete(card)}
      >
        {flashcardsTranslator.t("ui.delete")}
      </Menu.Item>
    </>
  );
};
