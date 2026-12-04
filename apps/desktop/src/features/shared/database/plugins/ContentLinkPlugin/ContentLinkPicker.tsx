import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { Check, Plus } from "lucide-react";
import { cn } from "@tau/ui";
import type { ColumnDef } from "@tau/database";
import type { EntityCandidate } from "@/types";
import { useContentLinkHost } from "../../ContentLinkHostContext";
import { useSharedDatabaseI18n } from "../../i18n";
import { ContentLinkChip } from "./ContentLinkChip";
import { CONTENT_LINK_KIND_ICON, contentLinkKindLabel } from "./kindMeta";
import { allowedKindsOf, contentLinkKey, isContentLinkKind } from "./model";
import type { ContentLinkColumnConfig, ContentLinkItem, ContentLinkKind } from "./types";

interface ContentLinkPickerProps {
  column: ColumnDef<ContentLinkColumnConfig>;
  value: ContentLinkItem[];
  onChange(items: ContentLinkItem[]): void;
  /** 「仅一项」选中后或 Esc 时调用 */
  onClose(): void;
  /** 批量编辑时仅在 Esc 关闭外层浮层 */
  onEscape?(): void;
}

type QuickCreateOption = { kind: "card" | "article"; label: string };

/** 关联内容内联选择器：已选胶囊 + 关键词搜索 + 类型过滤 + 快捷新建卡片/文章 */
export const ContentLinkPicker: React.FC<ContentLinkPickerProps> = ({
  column,
  value,
  onChange,
  onClose,
  onEscape,
}) => {
  const { t } = useSharedDatabaseI18n();
  const host = useContentLinkHost();
  const allowed = useMemo(() => allowedKindsOf(column.config), [column.config]);
  const single = column.config?.limit === "one";

  const [query, setQuery] = useState("");
  const [filterKind, setFilterKind] = useState<"all" | ContentLinkKind>("all");
  const [candidates, setCandidates] = useState<EntityCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [creating, setCreating] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchSeq = useRef(0);

  // 沿用 RelationPicker 会话校验：列配置、当前选择或组件卸载变化后丢弃迟到的新建回调
  const session = useRef<object>({});
  const pendingCreate = useRef<object | null>(null);
  const selectionKey = value.map(contentLinkKey).join(",");
  const current = useRef({ column, selectionKey });
  if (current.current.column !== column || current.current.selectionKey !== selectionKey) {
    current.current = { column, selectionKey };
    session.current = {};
    pendingCreate.current = null;
  }
  useLayoutEffect(
    () => () => {
      session.current = {};
      pendingCreate.current = null;
    },
    []
  );

  useEffect(() => {
    setFilterKind("all");
    setQuery("");
    setActiveIndex(0);
    queueMicrotask(() => inputRef.current?.focus());
  }, [column.id]);
  useEffect(() => setCreating(false), [column, selectionKey]);

  const effectiveKinds = useMemo<ContentLinkKind[]>(
    () => (filterKind === "all" ? allowed : allowed.includes(filterKind) ? [filterKind] : allowed),
    [allowed, filterKind]
  );

  useEffect(() => {
    if (!host) {
      setCandidates([]);
      return;
    }
    const seq = ++searchSeq.current;
    const timer = setTimeout(
      () => {
        setLoading(true);
        void host
          .search(effectiveKinds, query)
          .then(items => {
            if (seq !== searchSeq.current) return;
            setCandidates(items.filter(item => isContentLinkKind(item.kind)));
            setActiveIndex(0);
          })
          .catch(() => {
            if (seq === searchSeq.current) setCandidates([]);
          })
          .finally(() => {
            if (seq === searchSeq.current) setLoading(false);
          });
      },
      query.trim() ? 140 : 0
    );
    return () => clearTimeout(timer);
  }, [host, effectiveKinds, query]);

  const selectedKeys = useMemo(() => new Set(value.map(contentLinkKey)), [value]);

  const quickCreateOptions = useMemo<QuickCreateOption[]>(() => {
    const trimmed = query.trim();
    if (!trimmed || !host?.create) return [];
    const opts: QuickCreateOption[] = [];
    if (effectiveKinds.includes("card")) {
      opts.push({
        kind: "card",
        label: t("contentLink.picker.createCard", { title: trimmed }),
      });
    }
    if (effectiveKinds.includes("article")) {
      opts.push({
        kind: "article",
        label: t("contentLink.picker.createArticle", { title: trimmed }),
      });
    }
    return opts;
  }, [query, host, effectiveKinds, t]);

  const totalOptions = candidates.length + quickCreateOptions.length;

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, totalOptions]);

  const changeSelection = useMemoizedFn((next: ContentLinkItem[]) => {
    session.current = {};
    pendingCreate.current = null;
    setCreating(false);
    onChange(next);
  });

  const toggleCandidate = useMemoizedFn((candidate: EntityCandidate) => {
    if (!isContentLinkKind(candidate.kind)) return;
    const nextItem: ContentLinkItem = {
      kind: candidate.kind,
      id: candidate.id,
      title: candidate.title || undefined,
    };
    const key = contentLinkKey(nextItem);
    const exists = selectedKeys.has(key);
    if (single) {
      changeSelection(exists ? [] : [nextItem]);
      if (!exists) onClose();
      return;
    }
    changeSelection(exists ? value.filter(it => contentLinkKey(it) !== key) : [...value, nextItem]);
  });

  const handleQuickCreate = useMemoizedFn(async (kind: "card" | "article") => {
    if (!host?.create || pendingCreate.current || !query.trim()) return;
    const epoch = session.current;
    const request = {};
    pendingCreate.current = request;
    setCreating(true);
    try {
      const created = await host.create(kind, query.trim());
      if (session.current !== epoch || !created) return;
      changeSelection(single ? [created] : [...value, created]);
      setQuery("");
      if (single) onClose();
    } finally {
      if (pendingCreate.current === request) {
        pendingCreate.current = null;
        setCreating(false);
      }
    }
  });

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      (onEscape ?? onClose)();
      return;
    }
    if (event.key === "Backspace" && !query && value.length > 0) {
      event.preventDefault();
      changeSelection(value.slice(0, -1));
      return;
    }
    if (event.key === "ArrowDown" && totalOptions > 0) {
      event.preventDefault();
      setActiveIndex(prev => (prev + 1) % totalOptions);
      return;
    }
    if (event.key === "ArrowUp" && totalOptions > 0) {
      event.preventDefault();
      setActiveIndex(prev => (prev - 1 + totalOptions) % totalOptions);
      return;
    }
    if (event.key === "Enter" && totalOptions > 0) {
      event.preventDefault();
      if (activeIndex < candidates.length) {
        toggleCandidate(candidates[activeIndex]);
      } else {
        const opt = quickCreateOptions[activeIndex - candidates.length];
        if (opt) void handleQuickCreate(opt.kind);
      }
    }
  };

  return (
    <div
      className="flex w-[380px] flex-col p-1.5"
      onMouseDown={event => event.stopPropagation()}
      onKeyDown={handleKeyDown}
    >
      {/* 顶部已选胶囊 + 关键词搜索 */}
      <div className="border-line-1 -mx-1.5 -mt-1.5 flex min-h-[38px] flex-wrap items-center gap-1 border-b px-2 py-1.5">
        {value.map(item => {
          const key = contentLinkKey(item);
          const entry = host?.resolved.get(key);
          const missing = Boolean(entry?.missing);
          const title = missing
            ? item.title
              ? t("contentLink.deletedSuffix", { title: item.title })
              : t("contentLink.deleted")
            : entry?.title || item.title || t("contentLink.deleted");
          return (
            <ContentLinkChip
              key={key}
              kind={item.kind}
              title={title}
              missing={missing}
              onRemove={() => changeSelection(value.filter(it => contentLinkKey(it) !== key))}
              removeLabel={t("contentLink.remove")}
            />
          );
        })}
        <input
          ref={inputRef}
          data-autofocus
          type="text"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t("contentLink.picker.placeholder")}
          className="text-ink-1 placeholder:text-ink-3 h-6 min-w-[110px] flex-1 bg-transparent text-[13px] outline-none"
        />
      </div>

      {/* 类型过滤栏（仅允许 1 种类型时隐藏减少噪声） */}
      {allowed.length > 1 && (
        <div className="border-line-2 flex items-center gap-0.5 overflow-x-auto border-b py-1.5">
          <button
            type="button"
            onMouseDown={event => event.preventDefault()}
            onClick={() => setFilterKind("all")}
            className={cn(
              "h-6 flex-none cursor-pointer rounded-md px-2 text-[12px] transition-colors",
              filterKind === "all"
                ? "bg-selected text-accent-text font-medium"
                : "text-ink-2 hover:bg-hover hover:text-ink-1"
            )}
          >
            {t("contentLink.allTab")}
          </button>
          {allowed.map(kind => (
            <button
              key={kind}
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={() => setFilterKind(kind)}
              className={cn(
                "h-6 flex-none cursor-pointer rounded-md px-2 text-[12px] transition-colors",
                filterKind === kind
                  ? "bg-selected text-accent-text font-medium"
                  : "text-ink-2 hover:bg-hover hover:text-ink-1"
              )}
            >
              {contentLinkKindLabel(t, kind)}
            </button>
          ))}
        </div>
      )}

      {/* 分组提示行 */}
      <div className="text-ink-3 flex items-center justify-between px-2 py-1 text-[11.5px]">
        <span>
          {loading
            ? t("contentLink.picker.loading")
            : query.trim()
              ? t("contentLink.picker.matches")
              : t("contentLink.picker.recent")}
        </span>
        {!loading && <span>{t("contentLink.picker.count", { count: candidates.length })}</span>}
      </div>

      {/* 候选列表 + 快捷新建 */}
      <div ref={listRef} className="max-h-[236px] overflow-y-auto">
        {candidates.map((candidate, index) => {
          if (!isContentLinkKind(candidate.kind)) return null;
          const key = `${candidate.kind}:${candidate.id}`;
          const selected = selectedKeys.has(key);
          const Icon = CONTENT_LINK_KIND_ICON[candidate.kind];
          const kindLabel = contentLinkKindLabel(t, candidate.kind);
          const sub = candidate.meta ? `${kindLabel} · ${candidate.meta}` : kindLabel;
          return (
            <button
              key={key}
              type="button"
              data-option-index={index}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => toggleCandidate(candidate)}
              className={cn(
                "flex min-h-[38px] w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors",
                activeIndex === index ? "bg-hover" : "hover:bg-hover"
              )}
            >
              <span
                className={cn(
                  "grid size-[15px] flex-none place-items-center rounded-[4px]",
                  selected ? "bg-accent text-ink-inverse" : "ring-line-1 ring-[1.5px] ring-inset"
                )}
              >
                {selected && <Check className="size-2.5" strokeWidth={2.5} />}
              </span>
              <Icon className="text-ink-3 size-3.5 flex-none" strokeWidth={1.75} />
              <span className="flex min-w-0 flex-1 flex-col leading-[1.35]">
                <span className="text-ink-1 truncate text-[13px]">
                  {candidate.title || t("contentLink.deleted")}
                </span>
                <span className="text-ink-3 truncate text-[11.5px]">{sub}</span>
              </span>
            </button>
          );
        })}

        {quickCreateOptions.map((opt, offset) => {
          const index = candidates.length + offset;
          return (
            <button
              key={opt.kind}
              type="button"
              data-option-index={index}
              disabled={creating}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => void handleQuickCreate(opt.kind)}
              className={cn(
                "text-accent-text flex min-h-[34px] w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] transition-colors disabled:opacity-50",
                activeIndex === index ? "bg-hover" : "hover:bg-hover"
              )}
            >
              <Plus className="size-3.5 flex-none" />
              <span className="truncate">{opt.label}</span>
            </button>
          );
        })}

        {!loading && candidates.length === 0 && quickCreateOptions.length === 0 && (
          <div className="text-ink-3 py-5 text-center text-[12.5px]">
            {t("contentLink.picker.empty")}
          </div>
        )}
      </div>

      {/* 键盘快捷键底条 */}
      <div className="border-line-1 text-ink-3 -mx-1.5 mt-1.5 -mb-1.5 flex items-center gap-3 border-t px-3 py-1.5 text-[11.5px]">
        <span>
          <kbd className="font-mono text-[11px]">↑↓</kbd> {t("contentLink.picker.hintMove")}
        </span>
        <span>
          <kbd className="font-mono text-[11px]">↵</kbd> {t("contentLink.picker.hintSelect")}
        </span>
        <span>
          <kbd className="font-mono text-[11px]">Esc</kbd> {t("contentLink.picker.hintClose")}
        </span>
      </div>
    </div>
  );
};
