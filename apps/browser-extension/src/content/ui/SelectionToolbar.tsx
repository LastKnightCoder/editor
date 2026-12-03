import { useActionsI18n } from "../actions.i18n";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Copy,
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
  type HighlightColor,
} from "@tau/shared/browser-companion";
import { cn } from "@tau/ui";
import { hostSupportsMethod } from "../../shared/compat";
import { HIGHLIGHT_HEX } from "../page/highlights";
import { useCompanion } from "../state/store";
import { useController, useEscLayer } from "./context";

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
 * 新选区：五色高亮、批注、问 AI、摘录、复制；已有标注：换色、批注、问 AI、删除。
 */
export function SelectionToolbar() {
  const { t } = useActionsI18n();
  const controller = useController();
  const selection = useCompanion(state => state.selection);
  const annotations = useCompanion(state => state.annotations);
  const status = useCompanion(state => state.status);
  const canToCard =
    status.state !== "ready" || hostSupportsMethod(status, COMPANION_METHODS.annotationsToCard);
  const shortcuts = useCompanion(state => state.readingPrefs.selectionShortcuts);
  const ref = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useEscLayer(Boolean(selection), () => (menu ? setMenu(false) : controller.clearSelection()));

  useLayoutEffect(() => {
    setMenu(false);
  }, [selection?.annotationId, selection?.text]);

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
          onClick={() => setMenu(open => !open)}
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
