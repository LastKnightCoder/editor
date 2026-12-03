import { formulaFunctionDocs, type FormulaFnDoc, type FormulaFnCategory } from "./catalog";
import React, {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FunctionSquare, Search, Sparkles } from "lucide-react";
import { cn } from "@tau/ui";
import type PluginManager from "../../PluginManager";
import type { ColumnDef, RowData } from "../../types";
import {
  AGGREGATE_LABELS,
  aggregatesFor,
  columnRefText,
  createFormulaContext,
  enumTagColor,
  formatScalar,
  formulaErrorText,
  formulaEnumOf,
  getRowDeriver,
  inspectFormulaCursor,
  isFormulaCell,
  parseFormula,
  referencedColumns,
  tokenizeFormula,
  type Expr,
  type FormulaContext,
  type FormulaScope,
  type ValueType,
} from "../../core/formula";
import { checkFormula, formulaColumnsWith } from "./check";
import { generateFormula } from "./assist";
import { useDatabaseSlots } from "../../DatabaseHostContext";
import SelectList from "../../views/TableView/components/SelectList";
import { useDatabaseI18n, type DatabaseMessageKey, type DatabaseT } from "../../i18n";

const PREVIEW_ROWS = 4;
const editorTextClass =
  "px-3 py-2.5 font-mono text-[13px] leading-[1.65] break-words whitespace-pre-wrap [scrollbar-gutter:stable]";

export interface FormulaDraftValue {
  source: string;
  expr: Expr | null;
  output?: ValueType;
  parseError?: string | null;
}

export interface FormulaBuilderProps {
  scope: FormulaScope;
  source: string;
  onChange: (next: FormulaDraftValue) => void;
  columns: ColumnDef[];
  rows: RowData[];
  pluginManager: PluginManager;
  selfColumnId?: string;
  resultLabel?: string;
  error?: string | null;
  onSubmit?: () => void;
}

interface QuickTemplate {
  label: string;
  code: string;
}

interface CompletionItem {
  id: string;
  kind: "column" | "function" | "aggregate";
  label: string;
  hint: string;
  insertText: string;
  cursorOffset: number;
}

function buildQuickTemplates(
  t: DatabaseT,
  scope: FormulaScope,
  usable: ColumnDef[],
  columns: ColumnDef[],
  ctx: FormulaContext
): QuickTemplate[] {
  const refOf = (col: ColumnDef) => columnRefText(col, columns);
  const byType = (type: ValueType) =>
    usable.filter(col => ctx.resolveColumn(col.id)?.valueType === type);

  const dates = byType("date");
  const numbers = byType("number");
  const texts = byType("text");
  const list: QuickTemplate[] = [];

  if (scope === "footer") {
    if (numbers[0]) {
      list.push({
        label: t("formula.tpl.footerSum"),
        code: `round(sum(${refOf(numbers[0])}), 2)`,
      });
    }
    if (numbers.length >= 2) {
      list.push({
        label: t("formula.tpl.footerRatio"),
        code: `round(sum(${refOf(numbers[0])}) / sum(${refOf(numbers[1])}) * 100, 1)`,
      });
    }
    if (usable[0]) {
      list.push({
        label: t("formula.tpl.footerCount"),
        code: `countAll(${refOf(usable[0])})`,
      });
    }
    return list;
  }

  if (dates[0]) {
    list.push({
      label: t("formula.tpl.daysLeft"),
      code: `dateDiff(today(), ${refOf(dates[0])}, "day")`,
    });
    list.push({
      label: t("formula.tpl.overdueStatus"),
      code: `if(dateDiff(today(), ${refOf(dates[0])}, "day") < 0, "${t("formula.tpl.overdueYes")}", "${t("formula.tpl.overdueNo")}")`,
    });
    list.push({
      label: t("formula.tpl.monthBucket"),
      code: `formatDate(${refOf(dates[0])}, "YYYY-MM")`,
    });
  }
  if (numbers.length >= 2) {
    list.push({
      label: t("formula.tpl.percentRound"),
      code: `round(${refOf(numbers[0])} / ${refOf(numbers[1])} * 100, 1)`,
    });
  } else if (numbers[0]) {
    list.push({
      label: t("formula.tpl.coalesceZero"),
      code: `coalesce(${refOf(numbers[0])}, 0)`,
    });
  }
  if (texts[0] && list.length < 4) {
    list.push({
      label: t("formula.tpl.textTrim"),
      code: `trim(${refOf(texts[0])})`,
    });
  }
  return list.slice(0, 4);
}

const VALUE_TYPE_LABEL_KEYS: Record<ValueType, DatabaseMessageKey> = {
  number: "formula.type.number",
  text: "formula.type.text",
  boolean: "formula.type.boolean",
  date: "formula.type.date",
};

const CATEGORY_TABS: readonly { key: "all" | FormulaFnCategory; labelKey: DatabaseMessageKey }[] = [
  { key: "all", labelKey: "formula.cat.all" },
  { key: "date", labelKey: "formula.cat.date" },
  { key: "math", labelKey: "formula.cat.math" },
  { key: "text", labelKey: "formula.cat.text" },
  { key: "logic", labelKey: "formula.cat.logic" },
];

const FormulaBuilder: React.FC<FormulaBuilderProps> = memo(
  ({
    scope,
    source,
    onChange,
    columns,
    rows,
    pluginManager,
    selfColumnId,
    resultLabel,
    error,
    onSubmit,
  }) => {
    const { t } = useDatabaseI18n();
    const functionDocs = useMemo(() => formulaFunctionDocs(t), [t]);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const highlightRef = useRef<HTMLDivElement>(null);
    const pendingSelectionRef = useRef<number | null>(null);

    const [focused, setFocused] = useState(false);
    const [cursor, setCursor] = useState(source.length);
    const [refSearch, setRefSearch] = useState("");
    const [category, setCategory] = useState<"all" | FormulaFnCategory>("all");
    const [selectedFnName, setSelectedFnName] = useState<string>("dateDiff");
    const [completionDismissedAt, setCompletionDismissedAt] = useState<number | null>(null);
    const [completionIndex, setCompletionIndex] = useState(0);

    const ctx = useMemo(
      () => createFormulaContext(columns, pluginManager),
      [columns, pluginManager]
    );
    const usable = useMemo(
      () =>
        columns.filter(column => {
          if (column.id === selfColumnId) return false;
          if (scope === "footer") return true;
          return Boolean(ctx.resolveColumn(column.id));
        }),
      [columns, selfColumnId, scope, ctx]
    );

    const parsed = useMemo(
      () => (source.trim() ? parseFormula(source, columns, scope, ctx, t) : null),
      [source, columns, scope, ctx, t]
    );

    const check = useMemo(() => {
      if (!parsed || !parsed.ok) return null;
      return checkFormula(parsed.expr, scope, columns, rows, pluginManager, selfColumnId, t);
    }, [parsed, scope, columns, rows, pluginManager, selfColumnId, t]);

    const diagnostic =
      error ??
      (parsed && !parsed.ok ? parsed.error.message : null) ??
      (check && !check.ok ? check.message : null);

    const emitSource = (nextSource: string) => {
      if (!nextSource.trim()) {
        onChange({ source: nextSource, expr: null, parseError: null });
        return;
      }
      const nextParsed = parseFormula(nextSource, columns, scope, ctx, t);
      if (!nextParsed.ok) {
        onChange({ source: nextSource, expr: null, parseError: nextParsed.error.message });
        return;
      }
      const nextCheck = checkFormula(
        nextParsed.expr,
        scope,
        columns,
        rows,
        pluginManager,
        selfColumnId,
        t
      );
      onChange({
        source: nextSource,
        expr: nextParsed.expr,
        output: nextCheck.ok ? nextCheck.output : undefined,
        parseError: nextCheck.ok ? null : nextCheck.message,
      });
    };

    useLayoutEffect(() => {
      const nextCaret = pendingSelectionRef.current;
      if (nextCaret === null || !textareaRef.current) return;
      pendingSelectionRef.current = null;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(nextCaret, nextCaret);
    }, [source]);

    const insertSnippet = (
      snippet: string,
      caretOffset: number,
      replaceRange?: { start: number; end: number }
    ) => {
      const ta = textareaRef.current;
      const start = replaceRange?.start ?? ta?.selectionStart ?? source.length;
      const end = replaceRange?.end ?? ta?.selectionEnd ?? source.length;
      const nextSource = source.slice(0, start) + snippet + source.slice(end);
      const nextCaret = start + caretOffset;
      if (nextSource === source && ta) {
        pendingSelectionRef.current = null;
        ta.focus();
        ta.setSelectionRange(nextCaret, nextCaret);
      } else {
        pendingSelectionRef.current = nextCaret;
      }
      setCompletionDismissedAt(null);
      setCursor(nextCaret);
      emitSource(nextSource);
    };

    const templates = useMemo(
      () => buildQuickTemplates(t, scope, usable, columns, ctx),
      [t, scope, usable, columns, ctx]
    );

    // 词法高亮 tokens
    const tokens = useMemo(() => tokenizeFormula(source), [source]);

    // 光标上下文：补全 + 当前函数参数签名高亮
    const cursorContext = useMemo(() => inspectFormulaCursor(source, cursor), [source, cursor]);
    const aggregateArgument =
      scope === "footer" &&
      !!cursorContext.activeCall &&
      cursorContext.activeCall.argIndex === 0 &&
      Object.hasOwn(AGGREGATE_LABELS, cursorContext.activeCall.name);
    const activeFnDoc = useMemo(() => {
      const activeName = cursorContext.activeCall?.name;
      if (!activeName) return null;
      return functionDocs.find(doc => doc.name.toLowerCase() === activeName.toLowerCase()) ?? null;
    }, [cursorContext.activeCall, functionDocs]);

    // 联想补全候选列表
    const completions = useMemo<CompletionItem[]>(() => {
      const comp = cursorContext.completion;
      if (!focused || !comp || completionDismissedAt === cursor) return [];
      const q = comp.query.toLowerCase();
      const items: CompletionItem[] = [];

      if (comp.mode === "column" || q.length > 0) {
        for (const col of usable) {
          if (q && !col.title.toLowerCase().includes(q)) continue;
          const ref = columnRefText(col, columns);
          const type = ctx.resolveColumn(col.id)?.valueType;
          const hint = type ? t(VALUE_TYPE_LABEL_KEYS[type]) : t("formula.type.other");
          if (scope === "footer" && !aggregateArgument) {
            const aggOp = aggregatesFor(type ?? null)[0];
            const snippet = `${aggOp}(${ref})`;
            items.push({
              id: `agg:${col.id}`,
              kind: "aggregate",
              label: snippet,
              hint: t(`formula.agg.${aggOp}` as DatabaseMessageKey),
              insertText: snippet,
              cursorOffset: snippet.length,
            });
          } else {
            items.push({
              id: `col:${col.id}`,
              kind: "column",
              label: col.title,
              hint,
              insertText: ref,
              cursorOffset: ref.length,
            });
          }
        }
      }

      if (comp.mode === "any" && q.length > 0) {
        for (const doc of functionDocs) {
          if (!doc.name.toLowerCase().includes(q)) continue;
          items.push({
            id: `fn:${doc.name}`,
            kind: "function",
            label: `${doc.name}()`,
            hint: doc.description,
            insertText: doc.insertTemplate,
            cursorOffset: doc.cursorOffset,
          });
        }
      }

      return items.slice(0, 8);
    }, [
      cursorContext.completion,
      completionDismissedAt,
      cursor,
      usable,
      columns,
      ctx,
      scope,
      t,
      focused,
      aggregateArgument,
      functionDocs,
    ]);

    useEffect(() => {
      setCompletionIndex(0);
    }, [completions.length, cursorContext.completion?.query]);

    const applyCompletion = (item: CompletionItem) => {
      const comp = cursorContext.completion;
      if (!comp) return;
      insertSnippet(item.insertText, item.cursorOffset, {
        start: comp.replaceStart,
        end: comp.replaceEnd,
      });
    };

    // 参考面板筛选
    const trimmedRefSearch = refSearch.trim().toLowerCase();
    const filteredColumns = useMemo(
      () =>
        usable.filter(
          col => !trimmedRefSearch || col.title.toLowerCase().includes(trimmedRefSearch)
        ),
      [usable, trimmedRefSearch]
    );
    const filteredFunctions = useMemo(
      () =>
        functionDocs.filter(
          doc =>
            (category === "all" || doc.category === category) &&
            (!trimmedRefSearch ||
              doc.name.toLowerCase().includes(trimmedRefSearch) ||
              doc.description.toLowerCase().includes(trimmedRefSearch))
        ),
      [category, trimmedRefSearch, functionDocs]
    );

    const activeDoc: FormulaFnDoc =
      filteredFunctions.find(doc => doc.name === selectedFnName) ??
      filteredFunctions[0] ??
      functionDocs[0];

    const outputLabel = check?.ok && check.output ? t(VALUE_TYPE_LABEL_KEYS[check.output]) : null;

    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) return;

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && onSubmit) {
        event.preventDefault();
        onSubmit();
        return;
      }

      if (completions.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setCompletionIndex(prev => (prev + 1) % completions.length);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setCompletionIndex(prev => (prev - 1 + completions.length) % completions.length);
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const target = completions[completionIndex] ?? completions[0];
          if (target) applyCompletion(target);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setCompletionDismissedAt(cursor);
          return;
        }
      }
    };

    const syncCursor = () => {
      if (!textareaRef.current) return;
      setCursor(textareaRef.current.selectionStart ?? 0);
    };

    return (
      <div className="flex min-w-0 flex-col gap-3">
        {/* AI 一句话生成 */}
        <AssistBar
          source={source}
          scope={scope}
          columns={columns}
          rows={rows}
          pluginManager={pluginManager}
          selfColumnId={selfColumnId}
          usable={usable}
          onGenerated={generatedSource => {
            emitSource(generatedSource);
            setCursor(generatedSource.length);
          }}
        />

        {/* 快捷公式模板 */}
        {templates.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink-3 text-[11.5px]">{t("formula.templatesLabel")}</span>
            {templates.map(tpl => {
              const active = source.trim() === tpl.code.trim();
              return (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => {
                    emitSource(tpl.code);
                    setCursor(tpl.code.length);
                    textareaRef.current?.focus();
                  }}
                  className={cn(
                    "h-6 cursor-pointer rounded-full px-2.5 text-[11.5px] transition-colors",
                    active
                      ? "bg-accent-soft text-accent-text font-medium"
                      : "bg-hover text-ink-2 hover:bg-press hover:text-ink-1"
                  )}
                >
                  {tpl.label}
                </button>
              );
            })}
            {outputLabel && (
              <span className="bg-hover text-ink-2 ml-auto inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[11.5px]">
                <span className="bg-ok size-1.5 rounded-full" />
                {t("formula.outputType", { type: outputLabel })}
              </span>
            )}
          </div>
        )}

        {/* 单框 Overlay 语法高亮编辑区 */}
        <div className="relative">
          <div
            className={cn(
              "bg-surface rounded-tau-md overflow-hidden border transition-colors",
              diagnostic ? "border-danger" : "border-line-1 focus-within:border-accent"
            )}
          >
            <div className="relative min-h-[78px]">
              <div
                ref={highlightRef}
                aria-hidden="true"
                className={cn(
                  editorTextClass,
                  "text-ink-1 pointer-events-none min-h-[78px] max-h-[160px] overflow-hidden"
                )}
              >
                {source ? (
                  <>
                    {tokens.map((tok, index) => {
                      const cls =
                        tok.kind === "column"
                          ? "bg-accent-soft text-accent-text rounded-[4px]"
                          : tok.kind === "string"
                            ? "text-tag-1"
                            : tok.kind === "number"
                              ? "text-tag-3"
                              : tok.kind === "ident"
                                ? "text-tag-2"
                                : tok.kind === "op"
                                  ? "text-ink-2"
                                  : tok.kind === "unknown"
                                    ? "decoration-danger underline decoration-wavy underline-offset-2"
                                    : undefined;
                      return (
                        <span key={`${tok.start}-${index}`} className={cls}>
                          {source.slice(tok.start, tok.end)}
                        </span>
                      );
                    })}
                    {source.endsWith("\n") ? " " : null}
                  </>
                ) : (
                  <span className="text-ink-3 font-sans text-[12.5px]">
                    {scope === "footer"
                      ? t("formula.editor.footerPlaceholder")
                      : t("formula.editor.rowPlaceholder")}
                  </span>
                )}
              </div>
              <textarea
                ref={textareaRef}
                aria-label={t("formula.editor.ariaLabel")}
                value={source}
                spellCheck={false}
                onChange={event => {
                  setCompletionDismissedAt(null);
                  setCursor(event.target.selectionStart ?? event.target.value.length);
                  emitSource(event.target.value);
                }}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onSelect={syncCursor}
                onKeyDown={handleKeyDown}
                onKeyUp={syncCursor}
                onClick={syncCursor}
                onScroll={event => {
                  if (highlightRef.current) {
                    highlightRef.current.scrollTop = event.currentTarget.scrollTop;
                  }
                }}
                className={cn(
                  editorTextClass,
                  "caret-ink-1 selection:bg-accent-soft absolute inset-0 h-full w-full resize-none bg-transparent text-transparent outline-none"
                )}
              />
            </div>

            {/* 底沿状态条：纯纸底 + 细上边线，错误时转柔和危险底 */}
            <div
              className={cn(
                "flex min-h-[30px] items-center gap-2 border-t px-3 py-1 text-[12px]",
                diagnostic
                  ? "bg-danger-soft text-danger border-transparent"
                  : "bg-surface border-line-2 text-ink-3"
              )}
            >
              {diagnostic && <span className="min-w-0 flex-1 truncate">{diagnostic}</span>}
              {activeFnDoc ? (
                <span className="text-ink-2 min-w-0 flex-1 truncate font-mono text-[11.5px]">
                  <span className="text-tag-2 font-semibold">{activeFnDoc.name}</span>(
                  {activeFnDoc.params.map((param, idx) => (
                    <React.Fragment key={param}>
                      {idx > 0 && ", "}
                      <span
                        className={cn(
                          idx === cursorContext.activeCall?.argIndex &&
                            "bg-accent-soft text-accent-text rounded px-1 py-0.5 font-semibold"
                        )}
                      >
                        {param}
                      </span>
                    </React.Fragment>
                  ))}
                  )
                </span>
              ) : (
                !diagnostic && (
                  <span className="min-w-0 flex-1 truncate">
                    {scope === "footer"
                      ? t("formula.status.footerHint")
                      : t("formula.status.rowHint")}
                  </span>
                )
              )}
              {onSubmit && !diagnostic && (
                <span className="text-ink-3 shrink-0 font-mono text-[11px]">⌘Enter</span>
              )}
            </div>
          </div>

          {/* 键入联想补全弹层 */}
          {completions.length > 0 && (
            <div
              role="listbox"
              className="bg-surface border-line-1 shadow-float absolute top-[calc(100%+4px)] left-0 z-30 w-[320px] max-w-full rounded-[10px] border p-1"
            >
              {completions.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === completionIndex}
                  onMouseDown={event => {
                    event.preventDefault();
                    applyCompletion(item);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition-colors",
                    idx === completionIndex
                      ? "bg-accent-soft text-accent-text"
                      : "text-ink-1 hover:bg-hover"
                  )}
                >
                  <span
                    className={cn("shrink-0 font-medium", item.kind !== "column" && "font-mono")}
                  >
                    {item.label}
                  </span>
                  <span className="text-ink-3 ml-auto truncate text-[11px]">{item.hint}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 两栏参考面板（左：字段 + 函数；右：说明 + 填入示例） */}
        <div className="border-line-1 bg-surface rounded-tau-md grid h-[236px] grid-cols-[256px_1fr] overflow-hidden border">
          <div className="border-line-1 flex min-h-0 flex-col border-r">
            <div className="border-line-2 flex h-8 shrink-0 items-center gap-1.5 border-b px-2.5">
              <Search className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
              <input
                type="text"
                value={refSearch}
                onChange={event => setRefSearch(event.target.value)}
                placeholder={t("formula.ref.searchPlaceholder")}
                className="text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent text-[12px] outline-none"
              />
            </div>
            <div className="border-line-2 flex shrink-0 gap-0.5 overflow-x-auto border-b px-1.5 py-1">
              {CATEGORY_TABS.map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setCategory(tab.key)}
                  className={cn(
                    "h-[22px] shrink-0 cursor-pointer rounded-[5px] px-2 text-[11.5px] transition-colors",
                    category === tab.key
                      ? "bg-accent-soft text-accent-text font-medium"
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  {t(tab.labelKey)}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {filteredColumns.length > 0 && (
                <>
                  <div className="text-ink-3 px-2 pt-1 pb-0.5 text-[11px]">
                    {scope === "footer" ? t("formula.ref.footerColumns") : t("formula.ref.columns")}
                  </div>
                  {filteredColumns.map(col => {
                    const Icon = pluginManager.getPlugin(col.type)?.Icon;
                    const valueType = ctx.resolveColumn(col.id)?.valueType;
                    const ref = columnRefText(col, columns);
                    const aggOp =
                      scope === "footer" && !aggregateArgument
                        ? aggregatesFor(valueType ?? null)[0]
                        : null;
                    const snippet = aggOp ? `${aggOp}(${ref})` : ref;
                    return (
                      <button
                        key={col.id}
                        type="button"
                        onClick={() => insertSnippet(snippet, snippet.length)}
                        className="text-ink-1 hover:bg-hover flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-left text-[12.5px] transition-colors"
                      >
                        {Icon && <Icon className="text-ink-3 size-3.5 shrink-0" />}
                        <span className="min-w-0 flex-1 truncate">
                          {aggOp ? `${aggOp}(${col.title})` : col.title}
                        </span>
                        <span className="text-ink-3 shrink-0 text-[10.5px]">
                          {valueType
                            ? t(VALUE_TYPE_LABEL_KEYS[valueType])
                            : t("formula.type.other")}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}

              {filteredFunctions.length > 0 && (
                <>
                  <div className="text-ink-3 px-2 pt-2 pb-0.5 text-[11px]">
                    {t("formula.ref.functions")}
                  </div>
                  {filteredFunctions.map(doc => (
                    <button
                      key={doc.name}
                      type="button"
                      onMouseEnter={() => setSelectedFnName(doc.name)}
                      onFocus={() => setSelectedFnName(doc.name)}
                      onClick={() => {
                        setSelectedFnName(doc.name);
                        insertSnippet(doc.insertTemplate, doc.cursorOffset);
                      }}
                      className={cn(
                        "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-left text-[12px] transition-colors",
                        activeDoc.name === doc.name
                          ? "bg-hover text-accent-text font-medium"
                          : "text-ink-1 hover:bg-hover"
                      )}
                    >
                      <FunctionSquare className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
                      <span className="min-w-0 flex-1 truncate font-mono">{doc.name}()</span>
                      <span className="text-ink-3 shrink-0 text-[10.5px]">
                        {doc.returnType === "any"
                          ? t("formula.type.any")
                          : t(VALUE_TYPE_LABEL_KEYS[doc.returnType])}
                      </span>
                    </button>
                  ))}
                </>
              )}

              {filteredColumns.length === 0 && filteredFunctions.length === 0 && (
                <div className="text-ink-3 py-6 text-center text-[12px]">
                  {t("formula.ref.empty")}
                </div>
              )}
            </div>
          </div>

          {/* 右栏：选中函数说明与示例（纯纸底） */}
          <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto px-4 py-3.5">
            <div className="flex items-center gap-2">
              <span className="text-ink-1 font-mono text-[14px] font-semibold">
                {activeDoc.name}
              </span>
              <span className="bg-hover text-ink-2 rounded-full px-2 py-0.5 text-[11px]">
                {t("formula.ref.returns", {
                  type:
                    activeDoc.returnType === "any"
                      ? t("formula.type.any")
                      : t(VALUE_TYPE_LABEL_KEYS[activeDoc.returnType]),
                })}
              </span>
              <button
                type="button"
                onClick={() => insertSnippet(activeDoc.insertTemplate, activeDoc.cursorOffset)}
                className="bg-accent-soft text-accent-text hover:bg-accent hover:text-ink-inverse ml-auto h-6 cursor-pointer rounded-[6px] px-2.5 text-[11.5px] font-medium transition-colors"
              >
                {t("formula.ref.insertFn")}
              </button>
            </div>
            <p className="text-ink-2 text-[12.5px] leading-[1.55]">{activeDoc.description}</p>
            <div className="border-line-2 bg-surface text-ink-1 rounded-[7px] border px-2.5 py-1.5 font-mono text-[12px]">
              {activeDoc.signature}
            </div>
            <div className="border-line-2 flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-2">
              <div className="min-w-0">
                <div className="text-ink-1 truncate font-mono text-[12px]">{activeDoc.example}</div>
                <div className="text-ink-3 mt-0.5 text-[11.5px]">
                  {t("formula.ref.exampleResult", { result: activeDoc.exampleResult })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  emitSource(activeDoc.example);
                  setCursor(activeDoc.example.length);
                  textareaRef.current?.focus();
                }}
                className="bg-hover text-ink-2 hover:bg-press hover:text-ink-1 h-6 shrink-0 cursor-pointer rounded-[6px] px-2.5 text-[11.5px] transition-colors"
              >
                {t("formula.ref.useExample")}
              </button>
            </div>
          </div>
        </div>

        {/* 底部实时预览：纯纸底 + 留白分层，不画多余顶线 */}
        <Preview
          scope={scope}
          draft={parsed?.ok && check?.ok ? parsed.expr : null}
          output={check?.ok ? check.output : undefined}
          footerText={check?.ok ? check.footerText : undefined}
          columns={columns}
          rows={rows}
          ctx={ctx}
          pluginManager={pluginManager}
          selfColumnId={selfColumnId}
          resultLabel={resultLabel}
          hint={t("formula.preview.hint")}
        />
      </div>
    );
  }
);

FormulaBuilder.displayName = "FormulaBuilder";

/** 一句话描述生成公式；宿主未提供模型能力时不显示 */
const AssistBar: React.FC<{
  source: string;
  scope: FormulaScope;
  columns: ColumnDef[];
  rows: RowData[];
  pluginManager: PluginManager;
  selfColumnId?: string;
  usable: ColumnDef[];
  onGenerated: (source: string) => void;
}> = ({ source, scope, columns, rows, pluginManager, selfColumnId, usable, onGenerated }) => {
  const slots = useDatabaseSlots();
  const assist = slots.useFormulaAssist?.();
  const { t } = useDatabaseI18n();
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = useRef(0);
  useLayoutEffect(() => {
    setLoading(false);
    setError(null);
    return () => {
      version.current += 1;
    };
  }, [source, scope, selfColumnId]);
  if (!assist) return null;

  const run = async () => {
    if (!prompt.trim() || loading) return;
    const current = ++version.current;
    setLoading(true);
    setError(null);
    const result = await generateFormula({
      prompt,
      scope,
      columns,
      usable,
      rows,
      plugins: pluginManager,
      selfColumnId,
      ask: assist,
      t,
    });
    if (current !== version.current) return;
    setLoading(false);
    if (result.ok) onGenerated(result.source);
    else setError(result.message);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="border-line-1 bg-surface focus-within:border-accent rounded-tau-md flex h-9 items-center gap-2 border pr-1 pl-3">
        <Sparkles className="text-accent-text size-3.5 shrink-0" strokeWidth={1.75} />
        <input
          aria-label={t("formula.assist.label")}
          value={prompt}
          disabled={loading}
          onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void run();
            }
          }}
          placeholder={
            scope === "row"
              ? t("formula.assist.rowPlaceholder")
              : t("formula.assist.footerPlaceholder")
          }
          className="text-ink-1 placeholder:text-ink-3 text-tau-sm min-w-0 flex-1 bg-transparent outline-none"
        />
        <button
          type="button"
          disabled={!prompt.trim() || loading}
          onClick={() => void run()}
          className="bg-accent-soft text-accent-text hover:bg-accent hover:text-ink-inverse rounded-tau-sm h-7 shrink-0 cursor-pointer px-2.5 text-[12px] font-medium transition-colors disabled:cursor-default disabled:opacity-40"
        >
          {loading ? t("formula.assist.generating") : t("formula.assist.generate")}
        </button>
      </div>
      {error && <p className="text-danger text-tau-sm">{error}</p>}
    </div>
  );
};

const Preview: React.FC<{
  scope: FormulaScope;
  draft: Expr | null;
  output?: Parameters<typeof formatScalar>[1];
  footerText?: string;
  columns: ColumnDef[];
  rows: RowData[];
  ctx: FormulaContext;
  pluginManager: PluginManager;
  selfColumnId?: string;
  resultLabel?: string;
  hint: string;
}> = ({
  scope,
  draft,
  output,
  footerText,
  columns,
  rows,
  ctx,
  pluginManager,
  selfColumnId,
  resultLabel,
  hint,
}) => {
  const { t } = useDatabaseI18n();
  const previewId = selfColumnId ?? "__formula_preview__";
  const primary = columns.find(column => column.isPrimary);
  const table = useMemo(() => {
    if (scope !== "row" || !draft || !output) return null;
    const derive = getRowDeriver(
      formulaColumnsWith(columns, previewId, draft, output),
      pluginManager
    );
    const shown = referencedColumns(draft)
      .filter(id => id !== primary?.id)
      .flatMap(id => {
        const ref = ctx.resolveColumn(id);
        return ref ? [ref] : [];
      })
      .slice(0, 3);
    const enumValues = output === "text" ? formulaEnumOf(draft) : null;
    return {
      shown,
      enumValues,
      rows: rows.slice(0, PREVIEW_ROWS).map(row => {
        const cell = derive?.(row)[previewId];
        return {
          id: row.id,
          label: primary ? String(row[primary.id] ?? "") : row.id,
          values: shown.map(ref => formatScalar(ref.read(row), ref.valueType) || "—"),
          result:
            isFormulaCell(cell) && !cell.error ? formatScalar(cell.value, output) || "—" : "—",
          error: isFormulaCell(cell)
            ? cell.diagnostic
              ? formulaErrorText(cell.diagnostic, t)
              : cell.error
            : undefined,
        };
      }),
    };
  }, [scope, draft, output, columns, previewId, pluginManager, primary, ctx, rows, t]);

  let body: ReactNode = <span className="text-ink-3 text-tau-sm">{hint}</span>;
  if (scope === "footer" && footerText) {
    body = (
      <span className="text-ink-1 font-mono text-[20px] font-semibold tabular-nums">
        {footerText}
      </span>
    );
  }
  if (table) {
    body = (
      <table className="text-tau-sm w-full border-collapse">
        <thead>
          <tr className="text-ink-3 border-line-2 border-b text-left text-[11.5px]">
            <th className="py-1.5 pr-2 font-medium">
              {primary?.title ?? t("formula.preview.rowLabel")}
            </th>
            {table.shown.map(ref => (
              <th key={ref.id} className="py-1.5 pr-2 text-right font-medium">
                {ref.title}
              </th>
            ))}
            <th className="py-1.5 text-right font-medium">
              {resultLabel || t("formula.preview.result")}
            </th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(row => (
            <tr key={row.id} className="border-line-2 border-b border-dashed last:border-b-0">
              <td className="text-ink-2 max-w-[240px] truncate py-1.5 pr-2">
                {row.label || t("common.unnamed")}
              </td>
              {row.values.map((text, index) => (
                <td
                  key={index}
                  className="text-ink-2 py-1.5 pr-2 text-right font-mono tabular-nums"
                >
                  {text}
                </td>
              ))}
              <td
                className="text-ink-1 py-1.5 text-right font-mono font-semibold tabular-nums"
                title={row.error}
              >
                {(() => {
                  const color = enumTagColor(table.enumValues, row.result);
                  return color ? (
                    <SelectList
                      className="justify-end"
                      options={[{ id: row.result, name: row.result, color }]}
                    />
                  ) : (
                    row.result
                  );
                })()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div className="bg-surface flex min-w-0 flex-col gap-1.5 pt-2">
      <span className="text-ink-3 text-[11.5px]">
        {scope === "row"
          ? t("formula.preview.rows", { count: PREVIEW_ROWS })
          : t("formula.preview.footer")}
      </span>
      {body}
    </div>
  );
};

export default FormulaBuilder;
