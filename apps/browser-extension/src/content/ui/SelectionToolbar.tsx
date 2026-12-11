import { useActionsI18n } from "../actions.i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  GraduationCap,
  Languages,
  Layers,
  List,
  MessageCircle,
  MessageSquareText,
  Quote,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  COMPANION_METHODS,
  HIGHLIGHT_COLORS,
  type CompanionFlashcardDeck,
  type HighlightColor,
} from "@tau/shared/browser-companion";
import { cn } from "@tau/ui";
import { hostSupportsMethod } from "../../shared/compat";
import { HIGHLIGHT_HEX } from "../page/highlights";
import { useCompanion } from "../state/store";
import { useController, useEscLayer } from "./context";

type FlashcardQuickMode = "cloze" | "qa" | "reversible";

export function Swatch({
  color,
  size = 18,
  current = false,
}: {
  color: HighlightColor;
  size?: number;
  current?: boolean;
}) {
  const hex = HIGHLIGHT_HEX[color];
  return (
    <span
      className="block rounded-full"
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${hex} 30%, var(--tau-bg-surface))`,
        boxShadow: current
          ? `inset 0 0 0 1.5px ${hex}, 0 0 0 2px var(--tau-bg-surface), 0 0 0 3.5px ${hex}`
          : `inset 0 0 0 1.5px color-mix(in srgb, ${hex} 80%, transparent)`,
      }}
    />
  );
}

const TOOLBAR_GAP = 8;

/**
 * 选区工具条：只属于「选中」这个意图——选中文字或点中已有标注才出现，悬停正文什么都不出。
 * 新选区：五色高亮、批注、问 AI、摘录、制闪卡、复制；已有标注：换色、批注、问 AI、转卡片、制闪卡、删除。
 */
export function SelectionToolbar() {
  const { t } = useActionsI18n();
  const controller = useController();
  const selection = useCompanion(state => state.selection);
  const annotations = useCompanion(state => state.annotations);
  const status = useCompanion(state => state.status);
  const canToCard =
    status.state !== "ready" || hostSupportsMethod(status, COMPANION_METHODS.annotationsToCard);
  const canToFlashcard =
    status.state !== "ready" || hostSupportsMethod(status, COMPANION_METHODS.flashcardsCreate);
  const shortcuts = useCompanion(state => state.readingPrefs.selectionShortcuts);
  const ref = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [flashcardMenu, setFlashcardMenu] = useState(false);
  const [fcMode, setFcMode] = useState<FlashcardQuickMode>("cloze");
  const [fcDecks, setFcDecks] = useState<CompanionFlashcardDeck[]>([]);
  const [fcDecksLoading, setFcDecksLoading] = useState(false);
  const [fcConnectionId, setFcConnectionId] = useState<string>();
  const [fcDeckId, setFcDeckId] = useState<number | undefined>(() =>
    typeof controller.getLastFlashcardDeckId === "function"
      ? (controller.getLastFlashcardDeckId() ?? undefined)
      : undefined
  );
  const [fcAnswer, setFcAnswer] = useState("");
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useEscLayer(Boolean(selection), () => {
    if (flashcardMenu) return setFlashcardMenu(false);
    if (menu) return setMenu(false);
    return controller.clearSelection();
  });

  useLayoutEffect(() => {
    setMenu(false);
    setFlashcardMenu(false);
    setFcAnswer("");
  }, [selection?.annotationId, selection?.text]);

  useEffect(() => {
    if (!flashcardMenu) return;
    let cancelled = false;
    setFcDecksLoading(true);
    setFcConnectionId(undefined);
    const loadDecks = controller.listFlashcardDecks();
    void loadDecks
      .then(result => {
        if (cancelled || !result) return;
        const list = result.decks;
        setFcConnectionId(result.connectionId);
        setFcDecks(list);
        if (list.length > 0) {
          const remembered =
            typeof controller.getLastFlashcardDeckId === "function"
              ? controller.getLastFlashcardDeckId()
              : null;
          setFcDeckId(prev => {
            if (prev && list.some(d => d.id === prev)) return prev;
            if (remembered && list.some(d => d.id === remembered)) return remembered;
            return list[0].id;
          });
        } else {
          setFcDeckId(undefined);
        }
      })
      .finally(() => {
        if (!cancelled) setFcDecksLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [flashcardMenu, controller]);

  useLayoutEffect(() => {
    if (!selection || !ref.current) return setPosition(null);
    const width = ref.current.offsetWidth;
    const { rect } = selection;
    const left = Math.max(
      12,
      Math.min(innerWidth - width - 12, rect.left + rect.width / 2 - width / 2)
    );
    let top = rect.top - ref.current.offsetHeight - TOOLBAR_GAP;
    if (top < 12) top = rect.bottom + TOOLBAR_GAP;
    setPosition({ left, top });
  }, [selection]);

  if (!selection) return null;
  const current = selection.annotationId
    ? annotations.find(item => item.id === selection.annotationId)
    : undefined;

  const submitFlashcard = () => {
    if (fcDecksLoading || !fcConnectionId) return;
    const annId = selection.annotationId;
    const text = selection.text;
    const answer =
      fcMode === "cloze" ? undefined : fcAnswer.trim() || current?.note?.trim() || undefined;
    const targetDeckId = fcDeckId;
    const mode = fcMode;
    setFlashcardMenu(false);
    if (annId) {
      void controller.annotationToFlashcard(annId, {
        connectionId: fcConnectionId,
        deckId: targetDeckId,
        mode,
        answer,
      });
    } else {
      void controller.selectionToFlashcard({
        connectionId: fcConnectionId,
        text,
        deckId: targetDeckId,
        mode,
        answer,
      });
    }
    controller.clearSelection();
  };

  const renderFlashcardTrigger = () =>
    canToFlashcard ? (
      <div className="relative">
        <ToolButton
          icon={GraduationCap}
          tooltip={t("flashcard.create")}
          onClick={() => {
            setMenu(false);
            setFlashcardMenu(open => {
              const next = !open;
              if (next && current?.note && !fcAnswer) setFcAnswer(current.note);
              return next;
            });
          }}
        >
          {t("flashcard.create")}
          <ChevronDown size={13} strokeWidth={1.8} className="text-ink-3 -ml-0.5" />
        </ToolButton>
        {flashcardMenu && (
          <div
            role="dialog"
            aria-label={t("flashcard.create")}
            onMouseDown={event => event.stopPropagation()}
            className="bg-surface shadow-float border-line-1 rounded-tau-md absolute top-[38px] right-0 z-20 flex w-[248px] flex-col gap-2 border p-2.5 text-[12px]"
          >
            <div className="bg-hover grid grid-cols-3 gap-0.5 rounded-[7px] p-0.5">
              {(
                [
                  ["cloze", t("flashcard.modeCloze")],
                  ["qa", t("flashcard.modeQa")],
                  ["reversible", t("flashcard.modeReversible")],
                ] as const
              ).map(([modeKey, label]) => (
                <button
                  key={modeKey}
                  type="button"
                  onClick={() => setFcMode(modeKey)}
                  className={cn(
                    "h-6 rounded-[5px] px-1.5 text-[11.5px] font-medium transition-colors",
                    fcMode === modeKey
                      ? "bg-surface text-ink-1 shadow-xs"
                      : "text-ink-3 hover:text-ink-1"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {fcMode !== "cloze" && (
              <input
                type="text"
                value={fcAnswer}
                onChange={event => setFcAnswer(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submitFlashcard();
                  }
                }}
                placeholder={t("flashcard.answerPlaceholder")}
                className="border-line-1 bg-surface text-ink-1 placeholder:text-ink-4 focus:border-accent h-7 w-full rounded-[6px] border px-2 text-[12px] outline-none"
              />
            )}

            <div className="flex flex-col gap-1">
              <div className="text-ink-3 px-1 text-[11px] font-medium">
                {t("flashcard.selectDeck")}
              </div>
              <div className="max-h-[140px] overflow-y-auto rounded-[6px] border border-[var(--tau-line-2)] p-0.5">
                {fcDecksLoading ? (
                  <div className="text-ink-3 px-2 py-2 text-center text-[11.5px]">
                    {t("flashcard.loadingDecks")}
                  </div>
                ) : fcDecks.length === 0 ? (
                  <div className="text-ink-3 px-2 py-2 text-[11.5px]">
                    {t("flashcard.defaultDeck")}
                  </div>
                ) : (
                  fcDecks.map(deck => {
                    const active = fcDeckId === deck.id;
                    return (
                      <button
                        key={deck.id}
                        type="button"
                        onClick={() => setFcDeckId(deck.id)}
                        className={cn(
                          "flex w-full items-center gap-1.5 rounded-[5px] px-2 py-1 text-left text-[11.5px] transition-colors",
                          active
                            ? "bg-selected text-accent-text font-medium"
                            : "text-ink-2 hover:bg-hover hover:text-ink-1"
                        )}
                      >
                        <span className="shrink-0">{deck.emoji || "🧠"}</span>
                        <span className="min-w-0 flex-1 truncate">{deck.path || deck.name}</span>
                        {active && <Check size={12} strokeWidth={2} className="shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={submitFlashcard}
              disabled={fcDecksLoading || !fcConnectionId}
              className="bg-accent text-on-accent h-7 w-full rounded-[7px] text-[12px] font-medium transition-opacity hover:opacity-95"
            >
              {t("flashcard.confirm")}
            </button>
          </div>
        )}
      </div>
    ) : null;

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={t("selection.actions")}
      onMouseDown={event => event.preventDefault()}
      className="bg-surface shadow-float animate-tau-pop rounded-tau-md fixed z-40 flex min-h-[38px] max-w-[calc(100vw-24px)] flex-wrap items-center gap-0.5 px-[5px]"
      style={position ?? { left: -9999, top: -9999 }}
    >
      {HIGHLIGHT_COLORS.map((color, index) => (
        <button
          key={color}
          type="button"
          title={shortcuts ? `${t(`highlight.${color}`)} (${index + 1})` : t(`highlight.${color}`)}
          aria-label={t(`highlight.${color}`)}
          onClick={() => controller.highlight(color)}
          className="hover:bg-hover rounded-tau-sm grid h-7 w-[26px] place-items-center"
        >
          <Swatch color={color} current={current?.color === color} />
        </button>
      ))}
      <Divider />
      <ToolButton
        icon={MessageSquareText}
        tooltip={t("annotation.create")}
        shortcut={shortcuts ? "N" : undefined}
        onClick={() => controller.annotate()}
      >
        {t("annotation.create")}
      </ToolButton>
      <div className="relative">
        <ToolButton
          icon={Sparkles}
          accent
          tooltip={t("ask")}
          shortcut={shortcuts ? "A" : undefined}
          onClick={() => {
            setFlashcardMenu(false);
            setMenu(open => !open);
          }}
        >
          {t("ask")}
          <ChevronDown size={13} strokeWidth={1.8} className="text-ink-3 -ml-0.5" />
        </ToolButton>
        {menu && (
          <div
            role="menu"
            className="bg-surface shadow-float rounded-tau-md absolute top-[38px] left-0 z-10 min-w-[168px] p-1"
          >
            <MenuItem icon={Sparkles} onClick={() => void controller.quickAsk("explain")}>
              {t("quick.explain")}
            </MenuItem>
            <MenuItem icon={Languages} onClick={() => void controller.quickAsk("translate")}>
              {t("quick.translate")}
            </MenuItem>
            <MenuItem icon={List} onClick={() => void controller.quickAsk("summarize")}>
              {t("quick.summarize")}
            </MenuItem>
            <MenuItem icon={MessageCircle} onClick={() => void controller.quickAsk("free")}>
              {t("quick.free")}
            </MenuItem>
          </div>
        )}
      </div>
      {selection.annotationId ? (
        <>
          {canToCard && (
            <ToolButton
              icon={Layers}
              tooltip={t("annotations.toCard")}
              shortcut={shortcuts ? "C" : undefined}
              onClick={() => {
                const id = selection.annotationId;
                controller.clearSelection();
                if (id) void controller.annotationToCard(id);
              }}
            >
              {t("annotations.toCard")}
            </ToolButton>
          )}
          {renderFlashcardTrigger()}
          <Divider />
          <ToolButton
            icon={Trash2}
            danger
            tooltip={t("delete")}
            shortcut={shortcuts ? "Delete" : undefined}
            onClick={() => {
              const id = selection.annotationId;
              if (id) controller.removeAnnotation(id);
            }}
          >
            {t("delete")}
          </ToolButton>
        </>
      ) : (
        <>
          <ToolButton
            icon={Quote}
            tooltip={t("excerpt")}
            shortcut={shortcuts ? "Q" : undefined}
            onClick={() => controller.excerpt()}
          >
            {t("excerpt")}
          </ToolButton>
          {renderFlashcardTrigger()}
          <Divider />
          <ToolButton icon={Copy} label={t("copy")} onClick={() => controller.copySelection()} />
        </>
      )}
    </div>
  );
}

const Divider = () => <span className="bg-line-1 mx-1 h-[18px] w-px" />;

function ToolButton({
  icon: Icon,
  children,
  label,
  tooltip,
  shortcut,
  accent,
  danger,
  onClick,
}: {
  icon: typeof Copy;
  children?: React.ReactNode;
  label?: string;
  tooltip?: string;
  shortcut?: string;
  accent?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  const titleBase = label ?? tooltip;
  const title = titleBase ? (shortcut ? `${titleBase} (${shortcut})` : titleBase) : undefined;
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "text-ink-1 hover:bg-hover group/tool inline-flex h-7 items-center gap-[5px] whitespace-nowrap rounded-tau-sm px-2",
        danger && "hover:bg-danger-soft hover:text-danger"
      )}
    >
      <Icon
        size={15}
        strokeWidth={1.8}
        className={cn(
          accent ? "text-accent-text" : "text-ink-2",
          danger && "group-hover/tool:text-danger"
        )}
      />
      {children}
    </button>
  );
}

function MenuItem({
  icon: Icon,
  onClick,
  children,
}: {
  icon: typeof Copy;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="text-ink-1 hover:bg-hover rounded-tau-sm flex h-[30px] w-full items-center gap-2 px-2 text-left"
    >
      <Icon size={15} strokeWidth={1.8} className="text-ink-2" />
      {children}
    </button>
  );
}
