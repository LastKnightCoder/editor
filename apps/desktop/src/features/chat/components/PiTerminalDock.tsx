import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp, MessageCircleQuestion, TerminalSquare, X } from "lucide-react";
import { Button, IconButton, Menu, cn, toast } from "@tau/ui";
import { piSessionTerminalInput } from "@/commands/piSession";
import { useSidebarI18n } from "@/components/ChatSidebar/sidebar.i18n";
import {
  claimPiTerminal,
  collapsePiTerminal,
  expandPiTerminal,
  isPiTerminalOpenInState,
  releasePiTerminal,
  togglePiTerminal,
  usePiTerminal,
} from "./PiTerminalHost";

const HEIGHT_KEY = "tau.pi-terminal.height";
const MIN_HEIGHT = 160;
const DEFAULT_HEIGHT = 300;

function storedHeight(): number {
  const value = Number(localStorage.getItem(HEIGHT_KEY));
  return Number.isFinite(value) && value >= MIN_HEIGHT ? value : DEFAULT_HEIGHT;
}

function TerminalView({ sessionId }: { sessionId: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let closed = false;
    let dispose: (() => void) | undefined;
    void import("@/services/piTerminal")
      .then(({ connectPiTerminal }) => {
        if (closed || !container.current) return;
        dispose = connectPiTerminal(container.current, sessionId, error =>
          setError(error.message)
        ).dispose;
      })
      .catch(error => {
        if (!closed) setError(String(error));
      });
    return () => {
      closed = true;
      dispose?.();
    };
  }, [sessionId]);
  return (
    <>
      <div
        ref={container}
        className="bg-page min-h-0 flex-1 overflow-hidden px-2 py-1.5"
        // 按键全部交给 xterm（含 Esc），不触发页面级快捷键。
        onKeyDown={event => event.stopPropagation()}
      />
      {error && (
        <p role="alert" className="text-danger text-tau-sm px-3 py-1.5">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * 对话输入框上方的 Pi 原生交互面板：收起只隐藏面板、交互继续等待；
 * 「取消此交互」向终端发送 Esc；停止回答仍由输入框的停止按钮负责。
 */
export function PiTerminalDock({
  sessionId,
  isVisible,
}: {
  sessionId: string | undefined;
  isVisible: boolean;
}) {
  const { t } = useSidebarI18n();
  const owner = useId();
  const pending = usePiTerminal(state => (sessionId ? (state.pending[sessionId] ?? 0) : 0));
  const collapsed = usePiTerminal(state => !!sessionId && !!state.collapsed[sessionId]);
  const manual = usePiTerminal(state => !!sessionId && !!state.manual[sessionId]);
  const holder = usePiTerminal(state => (sessionId ? state.owners[sessionId] : undefined));
  const [height, setHeight] = useState(storedHeight);
  const [canceling, setCanceling] = useState(false);
  const open = !!sessionId && (manual || (pending > 0 && !collapsed));

  useEffect(() => {
    if (!open || !sessionId || !isVisible) return;
    claimPiTerminal(sessionId, owner);
    return () => releasePiTerminal(sessionId, owner);
  }, [open, sessionId, owner, holder, isVisible]);

  if (!sessionId || !isVisible) return null;
  if (!open) {
    if (!pending) return null;
    return (
      <button
        type="button"
        className="bg-warn-soft text-tau-sm rounded-tau-md mb-2 flex w-full items-center gap-2 px-3 py-2 text-left"
        onClick={() => expandPiTerminal(sessionId)}
      >
        <MessageCircleQuestion size={14} strokeWidth={1.75} className="text-warn shrink-0" />
        <span className="text-ink-1 min-w-0 flex-1 truncate font-medium">
          {t("terminal.waiting")}
        </span>
        <span className="text-ink-2 flex shrink-0 items-center gap-1">
          {t("terminal.expand")}
          <ChevronUp size={13} strokeWidth={1.75} />
        </span>
      </button>
    );
  }

  // 认领完成前不挂终端，避免同一会话短暂出现两个输入端。
  const elsewhere = holder !== owner;
  const cancel = () => {
    setCanceling(true);
    void piSessionTerminalInput(sessionId, "\x1b")
      .then(result => {
        if (!result.ok) throw new Error(result.error);
      })
      .catch(error => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => setCanceling(false));
  };
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    let next = startHeight;
    const move = (moveEvent: PointerEvent) => {
      next = Math.max(
        MIN_HEIGHT,
        Math.min(window.innerHeight * 0.7, startHeight + startY - moveEvent.clientY)
      );
      setHeight(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      localStorage.setItem(HEIGHT_KEY, String(Math.round(next)));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <section
      aria-label={t("terminal.title")}
      className="border-line-1 bg-surface rounded-tau-md relative mb-2 flex flex-col overflow-hidden border"
      style={{ height }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("terminal.resize")}
        className="hover:bg-accent/40 absolute inset-x-0 top-0 z-10 h-1 cursor-ns-resize"
        onPointerDown={startResize}
      />
      <header className="border-line-2 flex flex-none items-center gap-2 border-b py-1 pr-1 pl-3">
        <TerminalSquare size={14} strokeWidth={1.75} className="text-ink-2 shrink-0" />
        <span className="text-tau-sm text-ink-1 font-medium">{t("terminal.title")}</span>
        {pending > 0 && (
          <span className="text-tau-meta text-warn min-w-0 truncate">{t("terminal.waiting")}</span>
        )}
        <span className="flex-1" />
        {pending > 0 && (
          <Button size="sm" variant="ghost" disabled={canceling || elsewhere} onClick={cancel}>
            <X size={13} strokeWidth={1.75} />
            {t("terminal.cancel")}
          </Button>
        )}
        <IconButton
          aria-label={t("terminal.collapse")}
          title={pending > 0 ? t("terminal.collapseHint") : t("terminal.collapse")}
          onClick={() => collapsePiTerminal(sessionId)}
        >
          <ChevronDown size={14} strokeWidth={1.75} />
        </IconButton>
      </header>
      {elsewhere ? (
        holder && (
          <p className="text-tau-sm text-ink-3 grid flex-1 place-items-center px-4 text-center">
            {t("terminal.elsewhere")}
          </p>
        )
      ) : (
        <TerminalView key={sessionId} sessionId={sessionId} />
      )}
    </section>
  );
}

/**
 * 工作目录栏右侧的 Pi 终端单键开关：常态淡墨，展开为 accent 激活态，
 * 存在被收起的等待交互时叠加琥珀点提示。
 */
export function PiTerminalToggle({
  sessionId,
  compact = false,
}: {
  sessionId: string;
  compact?: boolean;
}) {
  const { t } = useSidebarI18n();
  const open = usePiTerminal(state => isPiTerminalOpenInState(state, sessionId));
  const pending = usePiTerminal(state => state.pending[sessionId] ?? 0);
  const label = open ? t("terminal.close") : t("terminal.open");

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={open}
      title={`${label} (Ctrl+\`)`}
      onClick={() => togglePiTerminal(sessionId)}
      className={cn(
        "rounded-tau-sm text-tau-meta ease-tau-out relative inline-flex h-6 shrink-0 items-center gap-1 px-1.5 transition-colors duration-[160ms]",
        open
          ? "bg-accent-soft text-accent-text hover:bg-selected font-medium"
          : "text-ink-3 hover:bg-hover hover:text-ink-1"
      )}
    >
      <TerminalSquare size={13} strokeWidth={1.75} className="shrink-0" />
      {!compact && <span>{t("terminal.title")}</span>}
      {pending > 0 && !open && (
        <span
          aria-hidden
          className="bg-warn ring-surface absolute top-0.5 right-0.5 size-1.5 rounded-full ring-1"
        />
      )}
    </button>
  );
}

/** 无工作目录栏的对话宿主（如学习项目）在标题行 ⋯ 菜单中的终端切换项。 */
export function PiTerminalMenuItem({ sessionId }: { sessionId: string }) {
  const { t } = useSidebarI18n();
  const open = usePiTerminal(state => isPiTerminalOpenInState(state, sessionId));

  return (
    <Menu.Item
      icon={<TerminalSquare size={14} strokeWidth={1.75} />}
      kbd="Ctrl+`"
      onSelect={() => togglePiTerminal(sessionId)}
    >
      {open ? t("terminal.close") : t("terminal.open")}
    </Menu.Item>
  );
}
