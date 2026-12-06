/**
 * 快速添加输入框的 `#` / `@` 行内自动补全：
 * 检测光标前的 `#词` 或 `@词`，用 AnchoredPanel 展示候选列表，支持 ↑/↓、Tab/Enter 补全、Esc 收起不清空输入。
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { AnchoredPanel, cn } from "@tau/ui";

export type QuickAddTrigger = "#" | "@";

export interface QuickAddTriggerMatch {
  trigger: QuickAddTrigger;
  query: string;
  /** 触发符号在字符串中的起始下标 */
  start: number;
  /** 当前光标下标 */
  end: number;
}

export interface QuickAddAutocompleteOption {
  key: string;
  label: string;
  /** 选中后替换进输入框的文本（不含触发符号 `#`/`@`） */
  insertValue: string;
  onSelect?: () => void;
  icon?: ReactNode;
  meta?: ReactNode;
}

const TRIGGER_RE = /(?:^|\s)([#＃@＠])([^\s#＃@＠]*)$/;

export function detectQuickAddTrigger(
  value: string,
  caret: number | null | undefined
): QuickAddTriggerMatch | null {
  if (caret == null || caret <= 0 || caret > value.length) return null;
  const before = value.slice(0, caret);
  const match = before.match(TRIGGER_RE);
  if (!match) return null;
  const trigger: QuickAddTrigger = match[1] === "#" || match[1] === "＃" ? "#" : "@";
  const query = match[2];
  return {
    trigger,
    query,
    start: caret - query.length - 1,
    end: caret,
  };
}

export function useQuickAddAutocomplete({
  inputRef,
  value,
  onChange,
  getOptions,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (nextValue: string) => void;
  getOptions: (trigger: QuickAddTrigger, query: string) => QuickAddAutocompleteOption[];
}) {
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);

  const syncCaret = useCallback(
    (el?: HTMLInputElement | null) => {
      const target = el ?? inputRef.current;
      if (!target) return;
      setCaret(target.selectionStart);
    },
    [inputRef]
  );

  const rawMatch = useMemo(
    () => (focused ? detectQuickAddTrigger(value, caret) : null),
    [focused, value, caret]
  );

  useEffect(() => {
    if (dismissedStart !== null && rawMatch?.start !== dismissedStart) {
      setDismissedStart(null);
    }
  }, [dismissedStart, rawMatch?.start]);

  const match = rawMatch && rawMatch.start !== dismissedStart ? rawMatch : null;

  const options = useMemo(
    () => (match ? getOptions(match.trigger, match.query) : []),
    [match, getOptions]
  );

  // 已完整打出唯一候选时自动隐去，避免按回车提交时被补全菜单多拦截一次
  const exactOnly =
    match !== null &&
    match.query.length > 0 &&
    options.length === 1 &&
    options[0].insertValue.toLowerCase() === match.query.toLowerCase();

  const open = Boolean(match && !exactOnly && options.length > 0);
  const activeIndex = options.length > 0 ? Math.min(active, options.length - 1) : 0;

  useEffect(() => {
    setActive(0);
  }, [match?.trigger, match?.query]);

  const applyOption = useCallback(
    (option: QuickAddAutocompleteOption, targetMatch: QuickAddTriggerMatch) => {
      const prefix = value.slice(0, targetMatch.start);
      const suffix = value.slice(targetMatch.end);
      const token = option.onSelect ? "" : `${targetMatch.trigger}${option.insertValue}`;
      const needsSpace = token.length > 0 && (suffix.length === 0 || !/^\s/.test(suffix));
      const nextValue = `${prefix}${token}${needsSpace ? " " : ""}${suffix}`;
      const nextCaret = prefix.length + token.length + (needsSpace ? 1 : 0);
      option.onSelect?.();
      onChange(nextValue);
      setCaret(nextCaret);
      setDismissedStart(null);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(nextCaret, nextCaret);
        } catch {
          /* 忽略非文本输入或卸载竞态 */
        }
      });
    },
    [inputRef, onChange, value]
  );

  const selectOption = useCallback(
    (option: QuickAddAutocompleteOption) => {
      if (!match) return;
      applyOption(option, match);
    },
    [applyOption, match]
  );

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>): boolean => {
      if (e.nativeEvent.isComposing) return false;
      const liveCaret = e.currentTarget.selectionStart;
      const liveMatch = focused ? detectQuickAddTrigger(value, liveCaret) : null;
      if (!liveMatch || liveMatch.start === dismissedStart) return false;
      const liveOptions = getOptions(liveMatch.trigger, liveMatch.query);
      const liveExactOnly =
        liveMatch.query.length > 0 &&
        liveOptions.length === 1 &&
        liveOptions[0].insertValue.toLowerCase() === liveMatch.query.toLowerCase();
      if (liveExactOnly || liveOptions.length === 0) return false;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + liveOptions.length) % liveOptions.length);
        return true;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        const chosen = liveOptions[Math.min(activeIndex, liveOptions.length - 1)];
        if (chosen) applyOption(chosen, liveMatch);
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedStart(liveMatch.start);
        return true;
      }
      return false;
    },
    [activeIndex, applyOption, dismissedStart, focused, getOptions, value]
  );

  return {
    open,
    activeTrigger: match?.trigger ?? null,
    options,
    activeIndex,
    listId,
    selectOption,
    handleKeyDown,
    syncCaret,
    onFocus: (el: HTMLInputElement) => {
      setFocused(true);
      syncCaret(el);
    },
    onBlur: () => setFocused(false),
  };
}

export function QuickAddAutocompleteMenu({
  anchor,
  open,
  listId,
  options,
  activeIndex,
  onSelect,
}: {
  anchor: HTMLElement | null;
  open: boolean;
  listId: string;
  options: QuickAddAutocompleteOption[];
  activeIndex: number;
  onSelect: (option: QuickAddAutocompleteOption) => void;
}) {
  return (
    <AnchoredPanel
      anchor={anchor}
      open={open}
      placement="bottom-start"
      className="max-w-[280px] min-w-[200px] p-1"
    >
      <div id={listId} role="listbox" className="max-h-[220px] overflow-y-auto">
        {options.map((option, index) => {
          const active = index === activeIndex;
          return (
            <div
              key={option.key}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={active}
              onMouseDown={e => e.preventDefault()}
              onClick={() => onSelect(option)}
              className={cn(
                "text-tau-sm rounded-tau-sm flex cursor-pointer items-center gap-2 px-2 py-1.5",
                active ? "bg-hover text-ink-1" : "text-ink-2 hover:bg-hover hover:text-ink-1"
              )}
            >
              {option.icon && <span className="flex shrink-0 items-center">{option.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {option.meta && (
                <span className="text-ink-3 text-tau-tiny shrink-0">{option.meta}</span>
              )}
            </div>
          );
        })}
      </div>
    </AnchoredPanel>
  );
}
