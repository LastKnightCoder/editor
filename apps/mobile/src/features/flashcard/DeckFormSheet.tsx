// 卡组新建/编辑表单（BottomSheet）：名称、上级卡组（自定义选择器）、描述、图标、调色板。

import { flashcardTranslator, useFlashcardI18n } from "./i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Check } from "lucide-react";
import DeckIcon, { deckIconKeys, toDeckIconKey } from "@tau/shared/deck-icon";
import {
  buildDeckTree,
  extractDeckParentId,
  getDeckAncestors,
  validateDeckParent,
  withDeckParentId,
} from "@tau/shared/flashcard-schedule";
import { BottomSheet } from "../../components/BottomSheet";
import { toast } from "../../components/toast";
import * as tauri from "../../services/tauri";
import { DECK_COLORS } from "./constants";
import type { FlashcardDeck } from "./types";
import { invalidateFlashcardQueries } from "./queries";

const inputClass = "input-base w-full px-3.5 py-3 font-semibold placeholder:font-medium";

type DeckFormSheetProps = {
  open: boolean;
  /** 传入 deck 为编辑态，null 为新建态 */
  deck: FlashcardDeck | null;
  decks?: FlashcardDeck[];
  defaultParentId?: number | null;
  onClose: () => void;
  onError: (error: unknown, fallback: string) => void;
  createDeck?: (input: {
    name: string;
    description: string;
    coverColor: string;
    emoji: string;
    meta?: Record<string, unknown> | null;
  }) => Promise<unknown>;
};

export function DeckFormSheet({
  open,
  deck,
  decks = [],
  defaultParentId = null,
  onClose,
  onError,
  createDeck,
}: DeckFormSheetProps) {
  useFlashcardI18n();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [emoji, setEmoji] = useState(deckIconKeys[0]);
  const [color, setColor] = useState(DECK_COLORS[0]);
  const [parentId, setParentId] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setName(deck?.name ?? "");
      setDescription(deck?.description ?? "");
      setEmoji(toDeckIconKey(deck?.emoji) ?? (deck?.emoji || deckIconKeys[0]));
      setColor(deck?.coverColor || DECK_COLORS[0]);
      setParentId(deck ? extractDeckParentId(deck.meta) : defaultParentId);
      setPickerOpen(false);
    }
    wasOpenRef.current = open;
  }, [open, deck, defaultParentId]);

  const parentChoices = useMemo(() => {
    const nodes = buildDeckTree(decks);
    return nodes
      .filter(node => validateDeckParent(decks, deck?.id ?? null, node.deck.id).ok)
      .map(node => ({
        deck: node.deck,
        depth: node.depth,
        path: getDeckAncestors(decks, node.deck.id)
          .map(d => d.name)
          .join(" / "),
      }));
  }, [decks, deck?.id]);

  const currentParentLabel = useMemo(() => {
    if (parentId == null) return flashcardTranslator.t("ui.topLevelDeck");
    const chain = getDeckAncestors(decks, parentId);
    return chain.length > 0
      ? chain.map(d => d.name).join(" / ")
      : flashcardTranslator.t("ui.topLevelDeck");
  }, [decks, parentId]);

  const submit = async () => {
    if (!name.trim()) {
      toast({ type: "warning", text: flashcardTranslator.t("ui.enterADeckName") });
      return;
    }
    setSaving(true);
    try {
      const nextMeta = withDeckParentId(deck?.meta, parentId);
      if (deck) {
        await tauri.flashcardUpdateDeck(deck.id, {
          name: name.trim(),
          description: description.trim(),
          coverColor: color,
          emoji,
          meta: nextMeta,
        });
      } else {
        await (createDeck ?? tauri.flashcardCreateDeck)({
          name: name.trim(),
          description: description.trim(),
          coverColor: color,
          emoji,
          meta: nextMeta,
        });
      }
      invalidateFlashcardQueries();
      onClose();
    } catch (error) {
      onError(
        error,
        deck
          ? flashcardTranslator.t("ui.couldNotSaveDeck")
          : flashcardTranslator.t("ui.couldNotCreateDeck")
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <BottomSheet
        open={open}
        dismissible={!saving}
        title={deck ? flashcardTranslator.t("ui.editDeck") : flashcardTranslator.t("ui.newDeck")}
        onClose={onClose}
      >
        <div className="flex max-h-[78vh] flex-col gap-4 overflow-y-auto px-5 pb-7">
          <div>
            <div className="text-ink-2 mb-2 text-[12.5px] font-extrabold">
              {flashcardTranslator.t("ui.name")}
            </div>
            <input
              className={inputClass}
              value={name}
              maxLength={30}
              placeholder={flashcardTranslator.t("ui.forExampleAlgorithmInterviews")}
              onChange={event => setName(event.target.value)}
            />
          </div>

          {decks.length > 0 ? (
            <div>
              <div className="text-ink-2 mb-2 text-[12.5px] font-extrabold">
                {flashcardTranslator.t("ui.parentDeck")}
              </div>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="bg-page active:bg-hover flex w-full items-center justify-between rounded-[14px] px-3.5 py-3 text-left"
              >
                <span className="text-ink-1 min-w-0 flex-1 truncate text-[13.5px] font-bold">
                  {currentParentLabel}
                </span>
                <ChevronRight size={16} className="text-ink-3 flex-none" />
              </button>
            </div>
          ) : null}

          <div>
            <div className="text-ink-2 mb-2 text-[12.5px] font-extrabold">
              {flashcardTranslator.t("ui.descriptionOptional")}
            </div>
            <input
              className={inputClass}
              value={description}
              maxLength={60}
              placeholder={flashcardTranslator.t("ui.whatWillYouLearnWithThisDeck")}
              onChange={event => setDescription(event.target.value)}
            />
          </div>
          <div>
            <div className="text-ink-2 mb-2 text-[12.5px] font-extrabold">
              {flashcardTranslator.t("ui.icon")}
            </div>
            <div className="grid grid-cols-6 gap-2">
              {deckIconKeys.map(item => (
                <button
                  key={item}
                  type="button"
                  aria-label={item}
                  aria-pressed={emoji === item}
                  onClick={() => setEmoji(item)}
                  className={`grid h-11 place-items-center rounded-[14px] transition-colors ${
                    emoji === item
                      ? "bg-accent-soft text-accent-text ring-accent ring-2"
                      : "bg-page text-ink-2 active:bg-hover"
                  }`}
                >
                  <DeckIcon emoji={item} className="size-5" />
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-ink-2 mb-2 text-[12.5px] font-extrabold">
              {flashcardTranslator.t("ui.color")}
            </div>
            <div className="flex flex-wrap gap-2.5">
              {DECK_COLORS.map(item => (
                <button
                  key={item}
                  type="button"
                  aria-label={flashcardTranslator.t("color.named", { color: item })}
                  onClick={() => setColor(item)}
                  className="h-9 w-9 rounded-full transition-transform active:scale-90"
                  style={{
                    background: item,
                    boxShadow:
                      color === item
                        ? "0 0 0 2.5px var(--tau-bg-surface), 0 0 0 5px " + item
                        : undefined,
                  }}
                />
              ))}
            </div>
          </div>
          <div
            className="bg-surface shadow-card flex items-center gap-3 rounded-[18px] p-3.5"
            style={{ borderLeft: `4px solid ${color}` }}
          >
            <DeckIcon emoji={emoji} className="size-5 flex-none" />
            <span className="text-ink-1 text-[14px] font-extrabold">
              {name.trim() || flashcardTranslator.t("ui.deckPreview")}
            </span>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void submit()}
            className="shadow-lift text-ink-inverse rounded-[17px] py-[15px] text-[15px] font-extrabold disabled:opacity-60"
            style={{ background: "var(--tau-accent)" }}
          >
            {saving ? flashcardTranslator.t("ui.saving") : flashcardTranslator.t("ui.save")}
          </button>
        </div>
      </BottomSheet>

      {/* 自定义上级卡组选择器（无原生 select） */}
      <BottomSheet
        open={pickerOpen}
        title={flashcardTranslator.t("ui.parentDeck")}
        onClose={() => setPickerOpen(false)}
      >
        <div className="flex max-h-[60vh] flex-col gap-1.5 overflow-y-auto px-5 pb-7">
          <button
            type="button"
            onClick={() => {
              setParentId(null);
              setPickerOpen(false);
            }}
            className={`flex items-center justify-between rounded-[14px] px-3.5 py-3 text-left text-[14px] font-bold ${
              parentId === null ? "bg-accent-soft text-accent" : "bg-page text-ink-1"
            }`}
          >
            <span>{flashcardTranslator.t("ui.topLevelDeck")}</span>
            {parentId === null ? <Check size={16} /> : null}
          </button>
          {parentChoices.map(item => (
            <button
              key={item.deck.id}
              type="button"
              onClick={() => {
                setParentId(item.deck.id);
                setPickerOpen(false);
              }}
              className={`flex items-center gap-2.5 rounded-[14px] px-3.5 py-3 text-left text-[14px] font-bold ${
                parentId === item.deck.id ? "bg-accent-soft text-accent" : "bg-page text-ink-1"
              }`}
            >
              <DeckIcon emoji={item.deck.emoji} className="size-4 flex-none" />
              <span className="min-w-0 flex-1 truncate">{item.path}</span>
              {parentId === item.deck.id ? <Check size={16} className="flex-none" /> : null}
            </button>
          ))}
        </div>
      </BottomSheet>
    </>
  );
}
