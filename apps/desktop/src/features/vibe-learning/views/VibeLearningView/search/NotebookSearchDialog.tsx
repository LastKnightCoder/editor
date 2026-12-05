import { notebookNumber, notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowLeftRight, Loader2, Search, X } from "lucide-react";
import { Dialog, DialogBody, cn } from "@tau/ui";
import { grepVLResourceContent, searchVLContent } from "@/commands/vibe-learning";
import type { VLResource } from "@/types/vibe-learning";
import { formatVLCitationTime, type VLCitationTarget } from "@/utils/vlCitation";
import { resourceIcon } from "../resourceKinds";
import type { NotebookChatScope } from "../useNotebookChatScope";
import {
  buildSearchCitationTarget,
  extractTranscriptTimeMs,
  isMediaResourceType,
  resolveEffectiveSearchScope,
  splitHighlightSegments,
  type NotebookSearchHit,
  type NotebookSearchMode,
  type NotebookSearchScopeMode,
} from "./notebookSearch";

const t = notebookTranslator.t;

const GREP_LIMIT = 50;
const SEMANTIC_LIMIT = 20;
const GREP_DEBOUNCE_MS = 180;
const SEMANTIC_DEBOUNCE_MS = 320;
const EMPTY_HITS: NotebookSearchHit[] = [];

interface NotebookSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  mainDbName: string;
  resources: VLResource[];
  scope: NotebookChatScope;
  onSelectHit: (target: VLCitationTarget) => void;
}

/**
 * Notebook 跨资料检索弹层：支持精确匹配（grep）与语义混合（FTS + 向量）双模式，
 * 默认跟随左栏勾选范围并支持一键切换全部资料；在当前项目内重开时保留上次查询上下文。
 */
export function NotebookSearchDialog({
  open,
  onOpenChange,
  projectId,
  mainDbName,
  resources,
  scope,
  onSelectHit,
}: NotebookSearchDialogProps) {
  useNotebookI18n();
  const scopeKey = `${mainDbName.replace(/\.db$/, "")}:${projectId}`;

  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<NotebookSearchMode>("grep");
  const [scopeMode, setScopeMode] = useState<NotebookSearchScopeMode>("scoped");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [isRegex, setIsRegex] = useState(false);

  const [result, setResult] = useState<{
    signature: string;
    hits: NotebookSearchHit[];
    error: string | null;
  } | null>(null);
  const [pendingSignature, setPendingSignature] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const prevScopeKeyRef = useRef(scopeKey);
  const reqSeqRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const inFlightRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const resourceById = useMemo(
    () => new Map(resources.map(resource => [resource.id, resource])),
    [resources]
  );

  // 切换数据库或 Notebook 项目时重置查询状态，避免跨项目串台
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    reqSeqRef.current += 1;
    setQuery("");
    setResult(null);
    setPendingSignature(null);
    setActiveIndex(0);
    setScopeMode("scoped");
  }, [scopeKey]);

  const effectiveScope = useMemo(
    () => resolveEffectiveSearchScope(scope, scopeMode),
    [scope, scopeMode]
  );
  const effectiveIdsKey = effectiveScope.resourceIds
    ? [...effectiveScope.resourceIds].sort((a, b) => a - b).join(",")
    : "all";
  const readyResourcesKey = JSON.stringify(
    scope.readyResources
      .map(resource => [resource.id, resource.markdownPath, resource.updateTime] as const)
      .sort((a, b) => a[0] - b[0])
  );
  const searchSignature = JSON.stringify([
    scopeKey,
    mode,
    effectiveIdsKey,
    readyResourcesKey,
    caseSensitive,
    isRegex,
    query.trim(),
  ]);
  const hasSearched = result?.signature === searchSignature;
  const hits = hasSearched ? result.hits : EMPTY_HITS;
  const error = hasSearched ? result.error : null;
  const loading = pendingSignature === searchSignature;

  useLayoutEffect(() => {
    setPendingSignature(null);
    return () => {
      reqSeqRef.current += 1;
      inFlightRef.current = null;
      clearTimeout(debounceTimerRef.current);
    };
  }, [open, searchSignature]);

  const executeSearch = useCallback(async () => {
    const trimmedQuery = query.trim();
    if (!open || !trimmedQuery || inFlightRef.current === searchSignature) return;
    const seq = ++reqSeqRef.current;
    if (effectiveScope.total === 0) {
      setResult({ signature: searchSignature, hits: [], error: null });
      setActiveIndex(0);
      return;
    }
    inFlightRef.current = searchSignature;
    setPendingSignature(searchSignature);

    try {
      if (mode === "grep") {
        const response = await grepVLResourceContent({
          projectId,
          mainDbName,
          query: trimmedQuery,
          isRegex,
          ignoreCase: !caseSensitive,
          limit: GREP_LIMIT,
          ...(effectiveScope.resourceIds !== undefined
            ? { resourceIds: effectiveScope.resourceIds }
            : {}),
        });
        if (seq !== reqSeqRef.current) return;
        if (!response.success) {
          setResult({
            signature: searchSignature,
            hits: [],
            error: response.error || t("search.error"),
          });
          return;
        }
        const mapped: NotebookSearchHit[] = response.results.map((item, idx) => {
          const res = resourceById.get(item.resourceId);
          const timeMs = isMediaResourceType(res)
            ? extractTranscriptTimeMs(item.preview)
            : undefined;
          return {
            id: `grep-${item.resourceId}-${item.lineNumber}-${item.startOffset}-${idx}`,
            mode: "grep",
            resourceId: item.resourceId,
            resourceName: res?.name ?? item.resourceName,
            lineNumber: item.lineNumber,
            startOffset: item.startOffset,
            endOffset: item.endOffset,
            timeMs,
            preview: item.preview,
            matchedText: item.matchedText,
          };
        });
        setResult({ signature: searchSignature, hits: mapped, error: null });
        setActiveIndex(0);
      } else {
        const results = await searchVLContent({
          projectId,
          mainDbName,
          query: trimmedQuery,
          limit: SEMANTIC_LIMIT,
          ...(effectiveScope.resourceIds !== undefined
            ? { resourceIds: effectiveScope.resourceIds }
            : {}),
        });
        if (seq !== reqSeqRef.current) return;
        const mapped: NotebookSearchHit[] = results.map((item, idx) => {
          const res = resourceById.get(item.resourceId);
          const rawPreview = (item.displayContent || item.content || "").trim();
          const compactPreview = rawPreview.replace(/\s+/g, " ").slice(0, 220);
          const timeMs = isMediaResourceType(res) ? extractTranscriptTimeMs(rawPreview) : undefined;
          return {
            id: `sem-${item.resourceId}-${item.chunkIndex ?? idx}-${idx}`,
            mode: "semantic",
            resourceId: item.resourceId,
            resourceName: res?.name ?? item.resourceName,
            headingPath: item.headingPath,
            lineNumber: item.chunkStartLine,
            endLine: item.chunkEndLine,
            startOffset: item.startOffset,
            endOffset: item.endOffset,
            timeMs,
            preview: compactPreview,
          };
        });
        setResult({ signature: searchSignature, hits: mapped, error: null });
        setActiveIndex(0);
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setResult({
        signature: searchSignature,
        hits: [],
        error: err instanceof Error ? err.message : t("search.error"),
      });
    } finally {
      if (seq === reqSeqRef.current) {
        inFlightRef.current = null;
        setPendingSignature(null);
      }
    }
  }, [
    caseSensitive,
    effectiveScope.resourceIds,
    effectiveScope.total,
    isRegex,
    mainDbName,
    mode,
    projectId,
    resourceById,
    open,
    query,
    searchSignature,
  ]);

  // 完成结果按查询签名复用；在途请求随签名或打开状态变化失效。
  useEffect(() => {
    if (!open || !query.trim() || hasSearched) return;
    const delay = mode === "grep" ? GREP_DEBOUNCE_MS : SEMANTIC_DEBOUNCE_MS;
    debounceTimerRef.current = setTimeout(() => void executeSearch(), delay);
    return () => clearTimeout(debounceTimerRef.current);
  }, [executeSearch, hasSearched, mode, open, query]);

  // 重开时全选上次输入，既方便直接覆盖新词也保留既有结果供方向键浏览
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      if (inputRef.current && inputRef.current.value) {
        inputRef.current.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // 键盘移动选区时保持高亮条目在视口内
  useEffect(() => {
    if (!open || hits.length === 0) return;
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, hits.length, open]);

  const handleSelectHit = useCallback(
    (hit: NotebookSearchHit) => {
      if (!hasSearched || loading) return;
      onOpenChange(false);
      onSelectHit(buildSearchCitationTarget({ hit, mainDbName, projectId }));
    },
    [hasSearched, loading, mainDbName, onOpenChange, onSelectHit, projectId]
  );

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      if (hits.length === 0) return;
      event.preventDefault();
      setActiveIndex(prev => (prev + 1) % hits.length);
    } else if (event.key === "ArrowUp") {
      if (hits.length === 0) return;
      event.preventDefault();
      setActiveIndex(prev => (prev - 1 + hits.length) % hits.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const trimmed = query.trim();
      if (!trimmed) return;
      if (!hasSearched || error) {
        clearTimeout(debounceTimerRef.current);
        void executeSearch();
        return;
      }
      if (loading) return;
      const target = hits[activeIndex];
      if (target) handleSelectHit(target);
    }
  };

  const coveredResourceCount = useMemo(() => new Set(hits.map(hit => hit.resourceId)).size, [hits]);

  const scopeButtonLabel = effectiveScope.fellBackToAll
    ? t("search.scopeFallbackAll", { total: notebookNumber(effectiveScope.total) })
    : effectiveScope.effectiveMode === "scoped"
      ? t("search.scopePartial", {
          selected: notebookNumber(effectiveScope.count),
          total: notebookNumber(effectiveScope.total),
        })
      : t("search.scopeAll", { total: notebookNumber(effectiveScope.total) });

  const canToggleScope = scope.isScoped && !scope.isEmptySelection;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("search.dialogTitle")}
      width={660}
      header={
        <div className="border-line-2 flex h-[50px] shrink-0 items-center gap-2.5 border-b px-4">
          {loading ? (
            <Loader2 className="text-accent-text size-4 shrink-0 animate-spin" strokeWidth={1.75} />
          ) : (
            <Search className="text-accent-text size-4 shrink-0" strokeWidth={1.75} />
          )}
          <input
            ref={inputRef}
            data-autofocus
            type="text"
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={
              mode === "grep" ? t("search.placeholderGrep") : t("search.placeholderSemantic")
            }
            aria-label={t("search.dialogTitle")}
            className="text-tau-body-lg text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 border-0 bg-transparent outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              aria-label={t("search.clear")}
              className="text-ink-3 hover:text-ink-1 hover:bg-hover grid size-6 shrink-0 cursor-pointer place-items-center rounded-[6px] transition-colors"
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="border-line-1 text-ink-3 hover:text-ink-1 hover:bg-hover shrink-0 cursor-pointer rounded-[5px] border px-1.5 py-0.5 font-mono text-[11px] transition-colors"
          >
            Esc
          </button>
        </div>
      }
    >
      {/* 固定模式与范围控制栏 */}
      <div className="border-line-2 bg-hover/40 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <div className="flex items-center gap-2">
          <div
            role="tablist"
            aria-label={t("search.modeLabel")}
            className="border-line-1 bg-hover/60 inline-flex items-center rounded-full border p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "grep"}
              onClick={() => setMode("grep")}
              className={cn(
                "text-tau-micro cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors",
                mode === "grep" ? "bg-surface text-ink-1 shadow-xs" : "text-ink-3 hover:text-ink-2"
              )}
            >
              {t("search.modeGrep")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "semantic"}
              onClick={() => setMode("semantic")}
              className={cn(
                "text-tau-micro cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors",
                mode === "semantic"
                  ? "bg-surface text-ink-1 shadow-xs"
                  : "text-ink-3 hover:text-ink-2"
              )}
            >
              {t("search.modeSemantic")}
            </button>
          </div>

          {mode === "grep" && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-pressed={caseSensitive}
                title={t("search.caseSensitive")}
                onClick={() => setCaseSensitive(prev => !prev)}
                className={cn(
                  "h-6 cursor-pointer rounded-[6px] border px-1.5 font-mono text-[11px] transition-colors",
                  caseSensitive
                    ? "border-accent/40 bg-accent-soft text-accent-text font-medium"
                    : "border-line-1 text-ink-3 hover:bg-hover hover:text-ink-1"
                )}
              >
                Aa
              </button>
              <button
                type="button"
                aria-pressed={isRegex}
                title={t("search.regex")}
                onClick={() => setIsRegex(prev => !prev)}
                className={cn(
                  "h-6 cursor-pointer rounded-[6px] border px-1.5 font-mono text-[11px] transition-colors",
                  isRegex
                    ? "border-accent/40 bg-accent-soft text-accent-text font-medium"
                    : "border-line-1 text-ink-3 hover:bg-hover hover:text-ink-1"
                )}
              >
                .*
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={!canToggleScope}
          onClick={() => setScopeMode(prev => (prev === "scoped" ? "all" : "scoped"))}
          className={cn(
            "border-line-1 bg-surface text-tau-micro text-ink-2 inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 transition-colors",
            canToggleScope ? "hover:text-ink-1 hover:bg-hover cursor-pointer" : "cursor-default"
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              effectiveScope.fellBackToAll ? "bg-warn" : "bg-accent"
            )}
          />
          <span>{scopeButtonLabel}</span>
          {canToggleScope && <ArrowLeftRight className="text-ink-3 size-3" strokeWidth={1.75} />}
        </button>
      </div>

      {/* 结果滚动区 */}
      <DialogBody className="!px-0 !py-0">
        {effectiveScope.total === 0 ? (
          <div className="text-tau-meta text-ink-3 px-6 py-10 text-center">
            {t("search.noReadyResources")}
          </div>
        ) : error ? (
          <div className="text-tau-meta text-danger px-6 py-10 text-center">{error}</div>
        ) : !query.trim() ? (
          <div className="text-tau-meta text-ink-3 px-6 py-10 text-center">
            {mode === "grep" ? t("search.emptyHintGrep") : t("search.emptyHintSemantic")}
          </div>
        ) : hasSearched && hits.length === 0 && !loading ? (
          <div className="flex flex-col items-center gap-2.5 px-6 py-10 text-center">
            <p className="text-tau-meta text-ink-3 m-0">
              {t("search.noResults", { query: query.trim() })}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {canToggleScope && scopeMode === "scoped" && (
                <button
                  type="button"
                  onClick={() => setScopeMode("all")}
                  className="text-tau-micro text-accent-text hover:bg-accent-soft cursor-pointer rounded-[6px] px-2 py-1 font-medium transition-colors"
                >
                  {t("search.tryAllResources")}
                </button>
              )}
              {mode === "grep" && (
                <button
                  type="button"
                  onClick={() => setMode("semantic")}
                  className="text-tau-micro text-accent-text hover:bg-accent-soft cursor-pointer rounded-[6px] px-2 py-1 font-medium transition-colors"
                >
                  {t("search.trySemantic")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div
            role="listbox"
            aria-label={t("search.resultsLabel")}
            className="divide-line-2 divide-y"
          >
            {hits.map((hit, idx) => {
              const res = resourceById.get(hit.resourceId);
              const Icon = res ? resourceIcon(res) : Search;
              const active = idx === activeIndex;
              const coordLabel =
                typeof hit.timeMs === "number"
                  ? formatVLCitationTime(hit.timeMs)
                  : typeof hit.lineNumber === "number"
                    ? hit.endLine && hit.endLine > hit.lineNumber
                      ? `L${hit.lineNumber}–L${hit.endLine}`
                      : `L${hit.lineNumber}`
                    : null;
              const segments =
                hit.mode === "grep"
                  ? splitHighlightSegments(hit.preview, hit.matchedText)
                  : [{ text: hit.preview, match: false }];

              return (
                <button
                  key={hit.id}
                  ref={el => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => handleSelectHit(hit)}
                  className={cn(
                    "flex w-full cursor-pointer flex-col gap-1 px-4 py-2.5 text-left transition-colors outline-none",
                    active ? "bg-selected/65" : "hover:bg-hover/60"
                  )}
                >
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Icon className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
                      <span className="text-ink-1 truncate font-medium">{hit.resourceName}</span>
                      {hit.headingPath && (
                        <span className="text-ink-3 truncate">· {hit.headingPath}</span>
                      )}
                    </div>
                    {coordLabel && (
                      <span className="bg-accent-soft text-accent-text shrink-0 rounded-[5px] px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
                        {coordLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-tau-meta text-ink-2 m-0 line-clamp-2 leading-relaxed break-words">
                    {segments.map((segment, segIdx) =>
                      segment.match ? (
                        <mark
                          key={segIdx}
                          className="bg-accent-soft text-ink-1 rounded-[3px] px-0.5 font-semibold"
                        >
                          {segment.text}
                        </mark>
                      ) : (
                        <span key={segIdx}>{segment.text}</span>
                      )
                    )}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </DialogBody>

      {/* 底部状态与键位提示 */}
      <div className="border-line-2 bg-hover/40 text-tau-micro text-ink-3 flex shrink-0 items-center justify-between gap-2 border-t px-4 py-2">
        <span className="tabular-nums">
          {loading
            ? t("search.searching")
            : hasSearched && hits.length > 0
              ? t("search.stats", {
                  hits: notebookNumber(hits.length),
                  resources: notebookNumber(coveredResourceCount),
                })
              : t("search.shortcutHint")}
        </span>
        <div className="hidden items-center gap-3 sm:flex">
          <span>
            <kbd className="font-mono">↑↓</kbd> {t("search.keyMove")}
          </span>
          <span>
            <kbd className="font-mono">↵</kbd> {t("search.keyJump")}
          </span>
        </div>
      </div>
    </Dialog>
  );
}
