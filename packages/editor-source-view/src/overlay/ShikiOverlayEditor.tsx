import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { cn } from "@tau/ui";
import {
  bindTextFieldTextarea,
  formatTextFieldInputFailure,
  type TextFieldInputFailure,
  type EditorTextField,
} from "@tau/editor/api";
import { useSourceI18n } from "../i18n";
import type { InlineSuggestionProvider } from "@tau/editor/api";
import { codeWithSuggestionAnchor, useSourceInlineSuggestion } from "./inlineSuggestion";
import { ShikiMagicMove } from "shiki-magic-move/react";
import type { HighlighterCore } from "shiki/core";

import { renderCodeWithShiki, resolveShikiLanguage } from "./shikiHighlighter";
import { parseHighlightLinesToSet } from "./highlightLineRanges";
import "./ShikiOverlayEditor.vendor.css";
import "shiki-magic-move/style.css";

/** 光标位置：行与列均从 0 起 */
export interface OverlayCursorPosition {
  line: number;
  ch: number;
}

/** 叠层编辑器的命令式接口（插入符号、恢复光标等宿主操作） */
export interface OverlayEditorController {
  focus: () => void;
  getValue: () => string;
  setValue: (value: string) => void;
  getCursor: () => OverlayCursorPosition;
  setCursor: (cursor: OverlayCursorPosition) => void;
  getLine: (line: number) => string;
  lastLine: () => number;
}

interface SelectionRange {
  start: number;
  end: number;
}

interface SelectionSnapshot extends SelectionRange {
  direction: HTMLTextAreaElement["selectionDirection"];
  value: string;
  allowValueChange?: boolean;
  pendingRestore?: boolean;
}

export interface OverlayKeydownHelpers {
  getValue: () => string;
  setValue: (value: string) => void;
  getCursor: () => OverlayCursorPosition;
  setCursor: (cursor: OverlayCursorPosition) => void;
  getSelection: () => SelectionRange;
  setSelection: (start: number, end: number) => void;
  getLine: (line: number) => string;
  lastLine: () => number;
}

interface ShikiOverlayEditorProps {
  value: string;
  textBinding?: EditorTextField | null;
  inlineSuggestions?: InlineSuggestionProvider;
  language: string;
  isDark: boolean;
  readOnly?: boolean;
  className?: string;
  allowScroll?: boolean;
  displayHeight?: number | null;
  heightHintValue?: string | null;
  onContentHeightChange?: (height: number) => void;
  magicMoveEnabled?: boolean;
  magicMoveHighlighter?: HighlighterCore | null;
  magicMoveTheme?: string;
  enableMagicMovePreview?: boolean;
  highlightLines?: string;
  /** 左侧行号栏 */
  lineNumbers?: boolean;
  /** 自动换行；调用方保证不与 magic-move 同时开启（token 为 inline-block，折行对不齐） */
  wrap?: boolean;
  /** 覆盖叠层字号（CSS font-size 值，缺省由 .ed-code-overlay 决定） */
  fontSize?: string;
  /** 需要短暂标出的行（0 起），配合 changedLinesVisible 淡入淡出 */
  changedLines?: ReadonlySet<number> | null;
  changedLinesVisible?: boolean;
  /** 点击行号（1 起） */
  onLineNumberClick?: (line: number, event: React.MouseEvent) => void;
  /** 每个逻辑行的顶部偏移（含上内边距），折行时一行可能占多个视觉行 */
  onLineTopsChange?: (tops: number[]) => void;
  onChange: (value: string) => void;
  onBlur?: () => void;
  onDidMount?: (controller: OverlayEditorController) => void;
  onWillUnmount?: (controller: OverlayEditorController) => void;
  onKeyDown?: (
    event: React.KeyboardEvent<HTMLTextAreaElement>,
    helpers: OverlayKeydownHelpers
  ) => void;
  onContextMenu?: (e: React.MouseEvent, selectedLines: { start: number; end: number }) => void;
}

const MIN_HEIGHT = 0;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;

const getLines = (value: string): string[] => {
  return value.split("\n");
};

const clamp = (value: number, min: number, max: number): number => {
  if (value < min) return min;
  if (value > max) return max;
  return value;
};

const getWheelDeltaPixels = (event: React.WheelEvent<HTMLElement>): number => {
  if (event.deltaMode === WHEEL_DELTA_LINE) {
    return event.deltaY * 16;
  }
  if (event.deltaMode === WHEEL_DELTA_PAGE) {
    return event.deltaY * event.currentTarget.clientWidth;
  }
  return event.deltaY;
};

const offsetToCursor = (value: string, offset: number): OverlayCursorPosition => {
  const target = clamp(offset, 0, value.length);
  let line = 0;
  let ch = 0;
  for (let i = 0; i < target; i += 1) {
    if (value[i] === "\n") {
      line += 1;
      ch = 0;
    } else {
      ch += 1;
    }
  }
  return { line, ch };
};

const cursorToOffset = (value: string, cursor: OverlayCursorPosition): number => {
  const lines = getLines(value);
  const maxLine = Math.max(lines.length - 1, 0);
  const targetLine = clamp(cursor.line, 0, maxLine);
  let offset = 0;
  for (let i = 0; i < targetLine; i += 1) {
    offset += (lines[i] || "").length + 1;
  }
  const targetLineText = lines[targetLine] || "";
  return offset + clamp(cursor.ch, 0, targetLineText.length);
};

interface LineBox {
  top: number;
  height: number;
}

const isSameLayout = (a: LineBox[], b: LineBox[]) =>
  a.length === b.length && a.every((box, i) => box.top === b[i].top && box.height === b[i].height);

const clampSelectionSnapshot = (snapshot: SelectionSnapshot, value: string): SelectionSnapshot => {
  return {
    ...snapshot,
    start: clamp(snapshot.start, 0, value.length),
    end: clamp(snapshot.end, 0, value.length),
    value,
  };
};

const ShikiOverlayEditor: React.FC<ShikiOverlayEditorProps> = ({
  value: propValue,
  textBinding,
  inlineSuggestions,
  language,
  isDark,
  readOnly = false,
  className,
  allowScroll = false,
  displayHeight = null,
  heightHintValue = null,
  onContentHeightChange,
  magicMoveEnabled = false,
  magicMoveHighlighter,
  magicMoveTheme,
  enableMagicMovePreview = false,
  highlightLines,
  lineNumbers = false,
  wrap = false,
  fontSize,
  changedLines = null,
  changedLinesVisible = false,
  onLineNumberClick,
  onLineTopsChange,
  onChange,
  onBlur,
  onDidMount,
  onWillUnmount,
  onKeyDown,
  onContextMenu,
}) => {
  const [boundValue, setBoundValue] = useState(propValue);
  const { locale } = useSourceI18n();
  const [bindingError, setBindingError] = useState<TextFieldInputFailure | null>(null);
  const value = textBinding ? boundValue : propValue;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const boundInput = useRef<ReturnType<typeof bindTextFieldTextarea> | null>(null);
  useLayoutEffect(() => {
    setBindingError(null);
    if (!textBinding || !textareaRef.current) return;
    const binding = bindTextFieldTextarea(
      textareaRef.current,
      textBinding,
      setBoundValue,
      (_message, failure) => setBindingError(failure)
    );
    boundInput.current = binding;
    return () => {
      binding.dispose();
      boundInput.current = null;
    };
  }, [textBinding]);
  const codeLayerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLPreElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const linesMeasureRef = useRef<HTMLDivElement | null>(null);
  const gutterInnerRef = useRef<HTMLDivElement | null>(null);
  const decoInnerRef = useRef<HTMLDivElement | null>(null);
  const [lineLayout, setLineLayout] = useState<LineBox[]>([]);
  const valueRef = useRef(value);
  const [codeHtml, setCodeHtml] = useState("");
  const suggestion = useSourceInlineSuggestion(
    textareaRef,
    textBinding,
    readOnly || bindingError || enableMagicMovePreview ? undefined : inlineSuggestions,
    language
  );
  const previewHtml = useMemo(
    () =>
      suggestion.preview
        ? codeWithSuggestionAnchor(codeHtml, value, suggestion.preview.stamp.offset)
        : null,
    [codeHtml, value, suggestion.preview]
  );
  useLayoutEffect(() => {
    if (!previewHtml || !suggestion.preview) return;
    const layer = codeLayerRef.current;
    const ghost = layer?.querySelector(".code-block-inline-suggestion");
    const pre = layer?.querySelector("pre");
    if (!layer || !ghost || !pre) return;
    const before = ghost.getBoundingClientRect();
    const height = pre.getBoundingClientRect().height;
    // 影子树里的候选不会被富文本剪贴板克隆。
    const shadow = ghost.shadowRoot ?? ghost.attachShadow({ mode: "open" });
    shadow.textContent = suggestion.preview.text;
    const after = ghost.getBoundingClientRect();
    const viewport = layer.getBoundingClientRect();
    const reflowed =
      Math.abs(pre.getBoundingClientRect().height - height) > 0.5 ||
      (wrap &&
        (Math.abs(after.left - before.left) > 0.5 || Math.abs(after.top - before.top) > 0.5));
    if (
      reflowed ||
      (viewport.width > 0 &&
        (after.left < viewport.left - 0.5 ||
          after.right > viewport.right + 0.5 ||
          after.top < viewport.top - 0.5 ||
          after.bottom > viewport.bottom + 0.5))
    ) {
      shadow.textContent = "";
      suggestion.controller?.clear();
    }
  }, [previewHtml, suggestion.controller, suggestion.preview, wrap]);
  const [editorHeight, setEditorHeight] = useState(0);
  const renderTaskIdRef = useRef(0);
  const measuredContentHeightRef = useRef(0);
  const selectionSnapshotRef = useRef<SelectionSnapshot | null>(null);

  valueRef.current = value;
  const lines = useMemo(() => getLines(value), [value]);
  const activeChangedLines = changedLines && changedLines.size > 0 ? changedLines : null;
  const hasChangedLines = activeChangedLines !== null;
  const needsLineLayout = lineNumbers || hasChangedLines || Boolean(onLineTopsChange);
  const highlightedLineSet = useMemo(
    () => parseHighlightLinesToSet(highlightLines, lines.length),
    [highlightLines, lines.length]
  );
  const shikiLanguage = useMemo(() => resolveShikiLanguage(language), [language]);
  const shikiTheme = magicMoveTheme || "github-light";
  const magicMoveKey = useMemo(() => `${shikiTheme}:${shikiLanguage}`, [shikiTheme, shikiLanguage]);
  const measuredValue = useMemo(() => {
    if (!heightHintValue) {
      return value;
    }
    return getLines(heightHintValue).length > getLines(value).length ? heightHintValue : value;
  }, [heightHintValue, value]);
  const measureContent = useMemo(() => {
    if (measuredValue.length === 0) {
      return "\u200b";
    }
    return measuredValue.endsWith("\n") ? `${measuredValue}\u200b` : measuredValue;
  }, [measuredValue]);

  const saveSelectionSnapshot = useCallback(
    (
      textarea: HTMLTextAreaElement | null = textareaRef.current,
      options: { allowValueChange?: boolean } = {}
    ) => {
      if (!textarea) {
        return;
      }
      selectionSnapshotRef.current = {
        start: textarea.selectionStart || 0,
        end: textarea.selectionEnd || 0,
        direction: textarea.selectionDirection,
        value: textarea.value,
        allowValueChange: options.allowValueChange,
        pendingRestore: options.allowValueChange,
      };
    },
    []
  );

  const measureLineLayout = useCallback(() => {
    const box = linesMeasureRef.current;
    if (!box) return;
    const next = Array.from(box.children, child => {
      const element = child as HTMLElement;
      return { top: element.offsetTop, height: element.offsetHeight };
    });
    setLineLayout(previous => (isSameLayout(previous, next) ? previous : next));
  }, []);

  useLayoutEffect(() => {
    if (needsLineLayout) measureLineLayout();
  }, [needsLineLayout, measureLineLayout, value, wrap, lineNumbers, isDark, fontSize]);

  useEffect(() => {
    onLineTopsChange?.(lineLayout.map(box => box.top));
  }, [lineLayout, onLineTopsChange]);

  const syncDecorationScroll = useCallback((scrollTop: number) => {
    const transform = scrollTop ? `translateY(${-scrollTop}px)` : "";
    if (gutterInnerRef.current) gutterInnerRef.current.style.transform = transform;
    if (decoInnerRef.current) decoInnerRef.current.style.transform = transform;
  }, []);

  useLayoutEffect(() => {
    syncDecorationScroll(textareaRef.current?.scrollTop ?? 0);
  });

  const syncHeight = useCallback(() => {
    const textarea = textareaRef.current;
    let measuredHeight = 0;
    if (textarea) {
      // 通过临时收缩 textarea 高度读取真实内容高度，避免受当前容器高度反向影响。
      const previousInlineHeight = textarea.style.height;
      textarea.style.height = "0px";
      measuredHeight = textarea.scrollHeight;
      textarea.style.height = previousInlineHeight;
    }
    const hintHeight =
      heightHintValue && measureRef.current ? measureRef.current.getBoundingClientRect().height : 0;
    const intrinsicHeight = Math.max(measuredHeight, hintHeight);
    const nextHeight = Math.max(MIN_HEIGHT, Math.ceil(intrinsicHeight));
    if (nextHeight !== measuredContentHeightRef.current) {
      measuredContentHeightRef.current = nextHeight;
      onContentHeightChange?.(nextHeight);
    }
    setEditorHeight(previousHeight => {
      const targetHeight = enableMagicMovePreview
        ? Math.max(previousHeight, nextHeight)
        : nextHeight;
      return targetHeight === previousHeight ? previousHeight : targetHeight;
    });
  }, [enableMagicMovePreview, heightHintValue, onContentHeightChange]);

  useEffect(() => {
    if (measuredContentHeightRef.current > 0) {
      onContentHeightChange?.(measuredContentHeightRef.current);
    }
  }, [onContentHeightChange]);

  useLayoutEffect(() => {
    syncHeight();
  }, [measureContent, isDark, syncHeight, wrap, lineNumbers, fontSize]);

  useEffect(() => {
    // 宽度变化（换行重排）或从隐藏态恢复可见时重测高度与逻辑行位置。
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    let lastWidth = root.getBoundingClientRect().width;
    const observer = new ResizeObserver(entries => {
      const entry = entries?.[0];
      if (!entry) {
        if (!wrap) return;
        syncHeight();
        if (needsLineLayout) measureLineLayout();
        return;
      }
      const width = entry.contentRect.width;
      if (width === lastWidth) return;
      const wasHidden = lastWidth === 0;
      lastWidth = width;
      if (width === 0) return;
      if (!wrap && !wasHidden) return;
      syncHeight();
      if (needsLineLayout) measureLineLayout();
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [wrap, needsLineLayout, syncHeight, measureLineLayout]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const snapshot = selectionSnapshotRef.current;
    if (textBinding || readOnly || !textarea || !snapshot || document.activeElement !== textarea) {
      return;
    }
    if (snapshot.value !== value && !snapshot.allowValueChange) {
      return;
    }

    const currentStart = textarea.selectionStart || 0;
    const currentEnd = textarea.selectionEnd || 0;
    const expected = clampSelectionSnapshot(snapshot, value);
    if (
      currentStart === expected.start &&
      currentEnd === expected.end &&
      textarea.selectionDirection === expected.direction
    ) {
      selectionSnapshotRef.current = {
        ...expected,
        allowValueChange: false,
        pendingRestore: false,
      };
      return;
    }

    textarea.setSelectionRange(expected.start, expected.end, expected.direction);
    selectionSnapshotRef.current = {
      ...expected,
      allowValueChange: false,
      pendingRestore: false,
    };
  }, [readOnly, value]);

  const needsStaticLayer =
    !(magicMoveEnabled && magicMoveHighlighter) || Boolean(suggestion.preview);
  useEffect(() => {
    if (!needsStaticLayer) return;

    const taskId = renderTaskIdRef.current + 1;
    renderTaskIdRef.current = taskId;

    let cancelled = false;
    const render = async () => {
      const html = await renderCodeWithShiki(value, language, isDark, highlightLines);
      if (!cancelled && renderTaskIdRef.current === taskId) {
        setCodeHtml(html);
      }
    };
    void render();

    return () => {
      cancelled = true;
    };
  }, [value, language, isDark, highlightLines, needsStaticLayer]);

  const applyMagicMoveLineHighlight = useCallback(() => {
    if (!magicMoveEnabled || !magicMoveHighlighter) {
      return;
    }
    const layer = codeLayerRef.current;
    if (!layer) return;

    const container = layer.querySelector(".code-block-shiki-magic") as HTMLElement | null;
    if (!container) return;

    const children = Array.from(container.children) as HTMLElement[];
    const contentChildren =
      children[0]?.style.position === "absolute" ? children.slice(1) : children;
    const tokens = contentChildren.filter(
      node => !node.className.includes("shiki-magic-move-leave")
    );

    const lines: HTMLElement[][] = [[]];
    tokens.forEach(node => {
      if (node.tagName === "BR") {
        lines.push([]);
        return;
      }
      lines[lines.length - 1].push(node);
    });
    const totalLines = Math.max(lines.length, 1);
    const highlighted = parseHighlightLinesToSet(highlightLines, totalLines);
    const hasHighlights = highlighted.size > 0;

    lines.forEach((lineTokens, index) => {
      const isHighlighted = highlighted.has(index + 1);
      lineTokens.forEach(token => {
        token.classList.toggle("highlighted", hasHighlights && isHighlighted);
        token.classList.toggle("dishonored", hasHighlights && !isHighlighted);
      });
    });
  }, [highlightLines, magicMoveEnabled, magicMoveHighlighter]);

  useEffect(() => {
    if (!magicMoveEnabled || !magicMoveHighlighter || !codeLayerRef.current) {
      return;
    }

    let rafId = 0;
    const scheduleApply = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        applyMagicMoveLineHighlight();
      });
    };

    scheduleApply();
    const observer = new MutationObserver(() => {
      scheduleApply();
    });
    observer.observe(codeLayerRef.current, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      observer.disconnect();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [applyMagicMoveLineHighlight, magicMoveEnabled, magicMoveHighlighter]);

  const controller = useMemo<OverlayEditorController>(() => {
    return {
      focus: () => {
        textareaRef.current?.focus();
      },
      getValue: () => {
        return textareaRef.current?.value ?? valueRef.current;
      },
      setValue: (nextValue: string) => {
        if (boundInput.current) boundInput.current.write(nextValue);
        else onChange(nextValue);
      },
      getCursor: () => {
        const textarea = textareaRef.current;
        if (!textarea) return { line: 0, ch: 0 };
        return offsetToCursor(textarea.value, textarea.selectionStart || 0);
      },
      setCursor: (cursor: OverlayCursorPosition) => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        const offset = cursorToOffset(textarea.value, cursor);
        textarea.focus();
        textarea.setSelectionRange(offset, offset);
        saveSelectionSnapshot(textarea);
      },
      getLine: (line: number) => {
        const lines = getLines(textareaRef.current?.value ?? valueRef.current);
        return lines[line] || "";
      },
      lastLine: () => {
        const lines = getLines(textareaRef.current?.value ?? valueRef.current);
        return Math.max(lines.length - 1, 0);
      },
    };
  }, [onChange, saveSelectionSnapshot]);

  useEffect(() => {
    onDidMount?.(controller);
    return () => {
      onWillUnmount?.(controller);
    };
  }, [controller, onDidMount, onWillUnmount]);

  const helpers: OverlayKeydownHelpers = useMemo(() => {
    return {
      getValue: () => textareaRef.current?.value ?? valueRef.current,
      setValue: (nextValue: string) => {
        controller.setValue(nextValue);
      },
      getCursor: () => controller.getCursor(),
      setCursor: (cursor: OverlayCursorPosition) => {
        controller.setCursor(cursor);
      },
      getSelection: () => {
        const textarea = textareaRef.current;
        if (!textarea) return { start: 0, end: 0 };
        return {
          start: textarea.selectionStart || 0,
          end: textarea.selectionEnd || 0,
        };
      },
      setSelection: (start: number, end: number) => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.setSelectionRange(start, end);
        saveSelectionSnapshot(textarea, { allowValueChange: true });
      },
      getLine: (line: number) => controller.getLine(line),
      lastLine: () => controller.lastLine(),
    };
  }, [controller, saveSelectionSnapshot]);

  const syncScrollPosition = useCallback(
    (source: HTMLElement, target: HTMLElement | null) => {
      if (!target) {
        return;
      }
      target.scrollTop = source.scrollTop;
      target.scrollLeft = source.scrollLeft;
      syncDecorationScroll(source.scrollTop);
    },
    [syncDecorationScroll]
  );

  const handleModWheelScroll = useCallback(
    (event: React.WheelEvent<HTMLElement>) => {
      if ((!event.ctrlKey && !event.metaKey) || event.deltaY === 0) {
        return;
      }

      const target = event.currentTarget;
      const maxScrollLeft = target.scrollWidth - target.clientWidth;
      if (maxScrollLeft <= 0) {
        return;
      }

      event.preventDefault();
      target.scrollLeft = clamp(target.scrollLeft + getWheelDeltaPixels(event), 0, maxScrollLeft);

      if (target === textareaRef.current) {
        syncScrollPosition(target, codeLayerRef.current);
      } else {
        syncScrollPosition(target, textareaRef.current);
      }
    },
    [syncScrollPosition]
  );

  return (
    <div
      ref={rootRef}
      className={cn(className)}
      data-line-numbers={lineNumbers || undefined}
      data-wrap={wrap || undefined}
      style={
        {
          height: `${displayHeight ?? editorHeight}px`,
          "--ed-code-gutter-digits": Math.max(String(lines.length).length, 2),
          ...(fontSize ? { "--ed-code-font-size": fontSize } : undefined),
        } as React.CSSProperties
      }
    >
      <pre ref={measureRef} className="code-block-shiki-measure" aria-hidden={true}>
        {measureContent}
      </pre>
      {needsLineLayout && (
        <div ref={linesMeasureRef} className="code-block-shiki-measure" aria-hidden={true}>
          {lines.map((line, index) => (
            <div key={index}>{line || "\u200b"}</div>
          ))}
        </div>
      )}
      {hasChangedLines && (
        <div
          className="code-block-shiki-deco"
          data-visible={changedLinesVisible || undefined}
          aria-hidden={true}
        >
          <div ref={decoInnerRef}>
            {[...activeChangedLines].map(index => {
              const box = lineLayout[index];
              return box ? (
                <div
                  key={index}
                  className="code-block-shiki-changed-line"
                  style={{ top: box.top, height: box.height }}
                />
              ) : null;
            })}
          </div>
        </div>
      )}
      {lineNumbers && (
        <div className="code-block-shiki-gutter" aria-hidden={true}>
          <div ref={gutterInnerRef}>
            {lineLayout.map((box, index) => (
              <div
                key={index}
                className={cn("code-block-shiki-line-number", {
                  "is-highlighted": highlightedLineSet.has(index + 1),
                  "is-changed": changedLinesVisible && changedLines?.has(index),
                  "is-clickable": !readOnly && onLineNumberClick,
                })}
                style={{ top: box.top }}
                onMouseDown={event => {
                  // 保留 textarea 的焦点与选区
                  if (!readOnly) event.preventDefault();
                }}
                onClick={event => {
                  if (!readOnly) onLineNumberClick?.(index + 1, event);
                }}
              >
                {index + 1}
              </div>
            ))}
          </div>
        </div>
      )}
      <div
        ref={codeLayerRef}
        className={cn("code-block-shiki-layer", {
          "code-block-shiki-layer-readonly": readOnly,
        })}
        style={{
          overflowX: wrap ? "hidden" : "auto",
          overflowY: allowScroll ? "auto" : "hidden",
        }}
        onScroll={event => {
          if (!readOnly || !textareaRef.current) {
            return;
          }
          syncScrollPosition(event.currentTarget, textareaRef.current);
        }}
        onWheel={handleModWheelScroll}
        aria-hidden={true}
      >
        {magicMoveEnabled && magicMoveHighlighter && !previewHtml ? (
          <ShikiMagicMove
            key={magicMoveKey}
            highlighter={magicMoveHighlighter}
            lang={shikiLanguage}
            theme={shikiTheme}
            code={value}
            className="code-block-shiki-magic"
            options={{
              duration: enableMagicMovePreview ? 550 : 0,
              lineNumbers: false,
            }}
          />
        ) : (
          <div
            className="code-block-shiki-html"
            dangerouslySetInnerHTML={{ __html: previewHtml ?? codeHtml }}
          />
        )}
      </div>
      {bindingError && <div role="alert">{formatTextFieldInputFailure(bindingError, locale)}</div>}
      <textarea
        // 绑定就绪前（textBinding 为 null）按受控值显示，就绪后由绑定直接写入
        ref={textareaRef}
        value={textBinding ? undefined : value}
        className="code-block-shiki-input"
        spellCheck={false}
        wrap={wrap ? "soft" : "off"}
        readOnly={readOnly || Boolean(bindingError)}
        style={{
          background: "transparent",
          WebkitTextFillColor: "transparent",
          overflowX: wrap ? "hidden" : "auto",
          overflowY: allowScroll ? "auto" : "hidden",
        }}
        onChange={event => {
          if (textBinding) return;
          selectionSnapshotRef.current = {
            start: event.target.selectionStart || 0,
            end: event.target.selectionEnd || 0,
            direction: event.target.selectionDirection,
            value: event.target.value,
            allowValueChange: true,
            pendingRestore: true,
          };
          onChange(event.target.value);
        }}
        onInput={
          suggestion.controller &&
          (event => {
            const input = event.nativeEvent as InputEvent;
            if (suggestion.composing.current || input.isComposing) return;
            if (input.inputType === "insertText" || input.inputType === "insertFromComposition")
              suggestion.controller?.userInput();
            else suggestion.controller?.clear();
          })
        }
        onCompositionStart={
          suggestion.controller &&
          (() => {
            suggestion.composing.current = true;
            suggestion.controller?.clear();
          })
        }
        onCompositionEnd={
          suggestion.controller &&
          (() => {
            suggestion.composing.current = false;
            suggestion.controller?.userInput();
          })
        }
        onPointerDown={suggestion.controller?.clear}
        onSelect={event => {
          suggestion.controller?.revalidate();
          if (selectionSnapshotRef.current?.pendingRestore) {
            return;
          }
          saveSelectionSnapshot(event.currentTarget);
        }}
        onBlur={() => {
          suggestion.controller?.clear();
          onBlur?.();
        }}
        onContextMenu={e => {
          if (!onContextMenu) return;
          const textarea = textareaRef.current;
          if (!textarea) return;
          const start = offsetToCursor(value, textarea.selectionStart || 0).line;
          const end = offsetToCursor(value, textarea.selectionEnd || 0).line;
          onContextMenu(e, { start, end });
        }}
        onScroll={event => {
          suggestion.controller?.clear();
          syncScrollPosition(event.currentTarget, codeLayerRef.current);
        }}
        onWheel={handleModWheelScroll}
        onKeyDown={event => {
          const native = event.nativeEvent;
          const plain =
            !event.defaultPrevented &&
            !native.isComposing &&
            !suggestion.composing.current &&
            native.keyCode !== 229 &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey;
          if (previewHtml && plain && event.key === "Tab" && suggestion.controller?.accept()) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          const preview = suggestion.preview;
          if (previewHtml && plain && event.key === "Escape" && preview) {
            setTimeout(() => {
              if (!native.defaultPrevented) suggestion.controller?.dismiss(preview);
            }, 0);
          }
          onKeyDown?.(event, helpers);
        }}
        data-shiki-language={shikiLanguage}
      />
    </div>
  );
};

export default ShikiOverlayEditor;
