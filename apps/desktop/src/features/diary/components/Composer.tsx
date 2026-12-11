/**
 * 输入条（聊天式输入）：停靠在纸底，左侧与日期列对齐「此刻 HH:mm」。
 * 复用与 MomentItem 相同的 `@tau/editor`（`getContentKit()`，隐藏块拖拽手柄）；
 * ↵ 发送、⇧↵ 硬换行（`insertBreak`，输入法组合及内嵌代码块等原生输入内不拦截）；
 * `#` 触发标签联想（↑↓ / ↵ / Tab / Esc），正文里残留的 `#词` 发送时也提取为标签；
 * 在标签频道里预置该标签。
 */

import { formatTime } from "../format";
import { useDiaryI18n } from "../i18n";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useMemoizedFn } from "ahooks";
import {
  Editor as SlateEditor,
  Element as SlateElement,
  Node,
  Range,
  Text,
  Transforms,
  type Descendant,
  type Path,
} from "slate";
import { ReactEditor } from "slate-react";
import { Hash, Plus, SendHorizontal } from "lucide-react";
import { Editor, type EditorRef, type IHotKeyConfig } from "@tau/editor";
import { ErrorBoundary, IconButton, Tag, cn, type TagColor } from "@tau/ui";
import { getContentKit } from "@/services/editorKit";
import { getContentLength, isContentEmpty } from "@/utils/helper";
import { extractInlineTags, hashQueryAt, type DiaryTag } from "../model";
import { TagPicker } from "./TagPicker";
import { TagDot } from "./bits";
import { DIARY_ROW_GRID } from "./layout";

export interface ComposerHandle {
  focus: () => void;
}

interface ComposerProps {
  now: number;
  tags: DiaryTag[];
  counts: Map<string, number>;
  /** 标签频道：预置进已选标签（输入条里看得见、可删，不再另起提示） */
  scopeTag: string | null;
  onSubmit: (input: { content: Descendant[]; tags: string[] }) => Promise<unknown>;
  onRecolor: (name: string, color: TagColor) => void;
  onClearTag: (name: string) => void;
  /** 输入条上方的一行（那年今日预告） */
  above?: React.ReactNode;
}

interface HashTarget {
  path: Path;
  start: number;
  end: number;
  query: string;
}

const createEmptyContent = (): Descendant[] => [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] } as unknown as Descendant,
];

const EMPTY_CONTENT = createEmptyContent();

const SKIP_HASH_ANCESTOR_TYPES = new Set(["link", "code-block", "inline-math", "math"]);

/** 代码块 / 公式 / 图片说明等块内自带原生输入或非编辑区，不接管其回车与标签联想 */
function isNestedNativeInput(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && Boolean(target.closest('[contenteditable="false"]')))
  );
}

function hashTargetAt(editor: SlateEditor | undefined): HashTarget | null {
  if (!editor?.selection || !Range.isCollapsed(editor.selection)) return null;
  const { path, offset } = editor.selection.anchor;
  if (!Node.has(editor, path)) return null;
  const node = Node.get(editor, path);
  if (!Text.isText(node) || (node as { code?: boolean }).code) return null;
  const skipAncestor = SlateEditor.above(editor, {
    at: path,
    match: n => SlateElement.isElement(n) && SKIP_HASH_ANCESTOR_TYPES.has(n.type),
  });
  if (skipAncestor) return null;
  const match = hashQueryAt(node.text, offset);
  if (!match) return null;
  return { path, start: match.start, end: offset, query: match.query };
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { now, tags, counts, scopeTag, onSubmit, onRecolor, onClearTag, above },
  ref
) {
  const { t, locale } = useDiaryI18n();
  const editorRef = useRef<EditorRef>(null);
  const [content, setContent] = useState<Descendant[]>(createEmptyContent);
  const contentRef = useRef<Descendant[]>(content);
  const [editorRevision, setEditorRevision] = useState(0);
  const restoreFocusRef = useRef(false);
  const [chosen, setChosen] = useState<string[]>(scopeTag ? [scopeTag] : []);
  const [hash, setHash] = useState<HashTarget | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [suggestClosed, setSuggestClosed] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  useImperativeHandle(ref, () => ({ focus: () => editorRef.current?.focus() }), []);

  // 切换频道：预置标签跟着换（不清正文）
  useEffect(() => {
    setChosen(scopeTag ? [scopeTag] : []);
  }, [scopeTag]);

  const suggestions = useMemo(() => {
    if (!hash || suggestClosed) return [];
    const q = hash.query.toLowerCase();
    const hits = tags
      .filter(tag => !chosen.includes(tag.name) && tag.name.toLowerCase().includes(q))
      .slice(0, 6)
      .map(tag => ({ name: tag.name, color: tag.color, create: false }));
    const creatable = hash.query && !tags.some(tag => tag.name === hash.query);
    return creatable
      ? [...hits, { name: hash.query, color: "gray" as TagColor, create: true }]
      : hits;
  }, [hash, suggestClosed, tags, chosen]);
  const suggestOpen = suggestions.length > 0;
  const active = Math.min(suggestIndex, Math.max(0, suggestions.length - 1));

  const syncHash = useMemoizedFn(() => {
    setHash(hashTargetAt(editorRef.current?.getEditor()));
  });

  const handleChange = useMemoizedFn((value: Descendant[], editor: SlateEditor) => {
    contentRef.current = value;
    setContent(value);
    setSuggestClosed(false);
    setHash(hashTargetAt(editor));
  });

  const handleInit = useMemoizedFn(() => {
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    editorRef.current?.focus();
  });

  const handleFocus = useMemoizedFn(() => {
    setSuggestClosed(false);
    syncHash();
  });

  const handleBlur = useMemoizedFn(() => {
    setSuggestClosed(true);
  });

  const pick = useMemoizedFn((name: string) => {
    const editor = editorRef.current?.getEditor();
    if (!editor || !hash) return;
    Transforms.delete(editor, {
      at: {
        anchor: { path: hash.path, offset: hash.start },
        focus: { path: hash.path, offset: hash.end },
      },
    });
    setChosen(prev => (prev.includes(name) ? prev : [...prev, name]));
    setSuggestIndex(0);
    setHash(null);
    requestAnimationFrame(() => {
      const current = editorRef.current?.getEditor();
      if (current) ReactEditor.focus(current);
    });
  });

  const submit = useMemoizedFn(async () => {
    if (sendingRef.current) return;
    const { content: cleaned, tags: inline } = extractInlineTags(contentRef.current);
    if (isContentEmpty(cleaned)) return;
    const wasFocused = editorRef.current?.isFocus() ?? false;
    sendingRef.current = true;
    setSending(true);
    try {
      await onSubmit({ content: cleaned, tags: [...new Set([...chosen, ...inline])] });
      const empty = createEmptyContent();
      contentRef.current = empty;
      restoreFocusRef.current = wasFocused;
      setContent(empty);
      setChosen(scopeTag ? [scopeTag] : []);
      setHash(null);
      setSuggestClosed(false);
      setSuggestIndex(0);
      setEditorRevision(revision => revision + 1);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  });

  const hotkeyConfigs = useMemo<IHotKeyConfig[]>(
    () => [
      {
        hotKey: ["enter", "mod+enter"],
        action: (_editor, event) => {
          if (isNestedNativeInput(event.target)) return;
          event.preventDefault();
          void submit();
        },
      },
      {
        hotKey: "shift+enter",
        action: (editor, event) => {
          if (isNestedNativeInput(event.target)) return;
          event.preventDefault();
          editor.insertBreak();
        },
      },
    ],
    [submit]
  );

  const handleSuggestKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!suggestOpen || e.nativeEvent.isComposing || isNestedNativeInput(e.target)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setSuggestIndex((active + step + suggestions.length) % suggestions.length);
      return;
    }
    if (
      (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) ||
      e.key === "Tab"
    ) {
      e.preventDefault();
      e.stopPropagation();
      pick(suggestions[active].name);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setSuggestClosed(true);
    }
  };

  const hasContent = useMemo(() => !isContentEmpty(content), [content]);
  const canSend = hasContent && !sending;
  const count = useMemo(() => getContentLength(content), [content]);

  return (
    <div className={DIARY_ROW_GRID}>
      <div className={cn("min-w-0", above ? "pt-[46px]" : "pt-2.5")}>
        <b className="text-tau-body block font-semibold">{t("composer.now")}</b>
        <span className="text-tau-meta text-ink-3 font-tau-mono tabular-nums">
          {formatTime(now, locale)}
        </span>
      </div>
      <div className="min-w-0">
        {/* 预告行：有内容才占位（多数日子没有往年同日，不留空行） */}
        {above && <div className="-mx-3.5 mb-1.5">{above}</div>}
        <div
          className={cn(
            "bg-surface ease-tau-out relative -mx-3.5 rounded-[14px] px-3.5 pb-2 pt-2.5 shadow-[0_0_0_1px_var(--tau-line-1)] transition-[box-shadow] duration-[160ms]",
            "focus-within:shadow-[0_0_0_1px_var(--tau-accent),var(--tau-focus-ring)]"
          )}
        >
          {suggestOpen && (
            <div
              role="listbox"
              aria-label={t("composer.suggestions")}
              className="bg-surface border-line-1 shadow-float rounded-tau-md absolute bottom-full left-0 z-10 mb-2 min-w-[200px] p-1.5"
            >
              <div className="text-tau-sm text-ink-3 px-2 pt-0.5 pb-1">{t("tag.label")}</div>
              {suggestions.map((s, i) => (
                <div
                  key={s.name + s.create}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={e => {
                    e.preventDefault();
                    pick(s.name);
                  }}
                  onMouseEnter={() => setSuggestIndex(i)}
                  className={cn(
                    "text-tau-body flex h-8 cursor-pointer items-center gap-2.5 rounded-[8px] px-2",
                    i === active && "bg-hover",
                    s.create && "text-accent-text"
                  )}
                >
                  {s.create ? (
                    <Plus className="size-[14px]" strokeWidth={1.75} />
                  ) : (
                    <TagDot color={s.color} />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {s.create ? t("tag.create", { name: s.name }) : s.name}
                  </span>
                  {!s.create && (
                    <span className="text-tau-sm text-ink-3 tabular-nums">
                      {(counts.get(s.name) ?? 0).toLocaleString(locale)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          <div
            onKeyDownCapture={handleSuggestKeyDown}
            className="max-h-[200px] overflow-x-hidden overflow-y-auto overscroll-contain"
          >
            <ErrorBoundary>
              <Editor
                key={editorRevision}
                ref={editorRef}
                kit={getContentKit()}
                initValue={EMPTY_CONTENT}
                readonly={false}
                showDragHandle={false}
                ariaLabel={t("composer.input")}
                placeHolder={t("composer.placeholder")}
                hotkeyConfigs={hotkeyConfigs}
                onInit={handleInit}
                onChange={handleChange}
                onSelectionChange={syncHash}
                onFocus={handleFocus}
                onBlur={handleBlur}
                className="text-tau-body-lg overflow-hidden leading-[1.8] outline-none"
              />
            </ErrorBoundary>
          </div>
          <div className="mt-1.5 flex min-h-7 items-center gap-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              {chosen.map(name => (
                <Tag
                  key={name}
                  color={tags.find(tag => tag.name === name)?.color ?? "gray"}
                  onRemove={() => setChosen(prev => prev.filter(item => item !== name))}
                >
                  {name}
                </Tag>
              ))}
              <TagPicker
                placement="top-start"
                selected={chosen}
                onChange={setChosen}
                tags={tags}
                counts={counts}
                onRecolor={onRecolor}
                onClear={onClearTag}
                trigger={
                  <button
                    type="button"
                    className="text-tau-sm text-ink-3 border-line-1 hover:text-ink-1 hover:border-ink-3 inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[7px] border border-dashed px-2"
                  >
                    <Hash className="size-3" strokeWidth={1.75} />
                    {t("tag.label")}
                  </button>
                }
              />
            </div>
            {count > 0 && (
              <span className="text-tau-sm text-ink-3 tabular-nums">
                {t("summary.words", { count, amount: count.toLocaleString(locale) })}
              </span>
            )}
            <IconButton
              title={t("composer.send")}
              disabled={!canSend}
              onClick={() => void submit()}
              className={cn(
                "size-7 rounded-[9px]",
                canSend ? "bg-accent text-ink-inverse hover:bg-accent-hover" : "text-ink-3"
              )}
            >
              <SendHorizontal className="size-[15px]" strokeWidth={1.75} />
            </IconButton>
          </div>
        </div>
        <div className="text-tau-sm text-ink-3 -mx-3.5 px-0.5 pt-1.5">
          <span>{t("composer.hint")}</span>
        </div>
      </div>
    </div>
  );
});
