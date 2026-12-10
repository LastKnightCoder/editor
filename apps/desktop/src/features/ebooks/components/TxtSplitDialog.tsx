/**
 * TXT 导入分章预览与事后重分章弹窗：
 * - 通透暖白纸面（统一 bg-surface + 轻分隔线），紧凑上下布局（760×560）；
 * - 全部使用 @tau/ui Select / Dialog / Checkbox，不使用系统原生 <select>；
 * - AI 自动识别与白话定制结果透明展示实际正则与生效参数，下方实时联动目录与正文预览。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Sparkles, Star } from "lucide-react";
import { Button, Checkbox, Dialog, Input, Select, cn, toast } from "@tau/ui";
import {
  DEFAULT_TXT_PARSE_OPTIONS,
  TXT_SPLIT_PRESETS,
  decodeTxtBytes,
  normalizeTxtParseOptions,
  type TxtEncodingOption,
  type TxtParseOptions,
  type TxtSplitResult,
} from "@tau/epub-engine";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { getDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import { splitTxtInWorker } from "../txtSplitPreview";
import { generateTxtSplitRuleWithAi } from "../txtSplitAi";
import { useTxtSplitPrefs } from "../txtSplitPrefs";

export interface TxtSplitSourceFile {
  id: string;
  fileName: string;
  bytes: Uint8Array;
  initialOptions?: TxtParseOptions | null;
}

interface TxtSplitDialogProps {
  open: boolean;
  mode: "import" | "resplit";
  sources: TxtSplitSourceFile[];
  /** 事后重分章时传入已有标注数，大于 0 显示定位风险提示 */
  annotationCount?: number;
  onClose: () => void;
  /** 确认返回按 source.id 映射的最终分章规则与章节数 */
  onConfirm: (result: {
    optionsById: Record<string, TxtParseOptions>;
    chapterCountById: Record<string, number>;
    applyToAll: boolean;
  }) => void | Promise<void>;
}

const ENCODING_OPTIONS_BASE: Array<{ value: TxtEncodingOption; label: string }> = [
  { value: "utf-8", label: "编码：UTF-8" },
  { value: "gb18030", label: "编码：GB18030 / GBK" },
  { value: "utf-16le", label: "编码：UTF-16LE" },
  { value: "utf-16be", label: "编码：UTF-16BE" },
];

const QUICK_AI_HINTS = [
  "跳过开头目录，识别正文标题",
  "只按大卷分章，不要切太碎",
  "无标题，按每 1 万字段落均分",
];

function formatBytes(len: number): string {
  if (len >= 1024 * 1024) return `${(len / (1024 * 1024)).toFixed(1)} MB`;
  if (len >= 1024) return `${Math.round(len / 1024)} KB`;
  return `${len} B`;
}

export function TxtSplitDialog({
  open,
  mode,
  sources,
  annotationCount = 0,
  onClose,
  onConfirm,
}: TxtSplitDialogProps) {
  const activeDb = useSettingStore(s => s.setting.database.active);
  const connectionId = useDatabaseConnectionId(activeDb);
  const customPresets = useTxtSplitPrefs(s => s.customPresets);
  const addCustomPreset = useTxtSplitPrefs(s => s.addCustomPreset);
  const skipSingleTxtDialog = useTxtSplitPrefs(s => s.skipSingleTxtDialog);
  const setSkipSingleTxtDialog = useTxtSplitPrefs(s => s.setSkipSingleTxtDialog);

  const [activeIndex, setActiveIndex] = useState(0);
  const [optionsById, setOptionsById] = useState<Record<string, TxtParseOptions>>({});
  const [presetById, setPresetById] = useState<Record<string, string>>({});
  const [selectedChapter, setSelectedChapter] = useState(0);
  const [advOpen, setAdvOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiExplanation, setAiExplanation] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const aiAbortRef = useRef<AbortController | null>(null);
  const confirmAbortRef = useRef<AbortController | null>(null);

  const submittingRef = useRef(false);
  const sessionRef = useRef<{
    sources: TxtSplitSourceFile[];
    database: string;
    connectionId?: string;
  } | null>(null);
  const cancelAi = useCallback(() => {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
  }, []);
  useEffect(
    () => () => {
      cancelAi();
      sessionRef.current = null;
    },
    [cancelAi]
  );

  // 同一打开会话保留草稿；预设列表和等价的 sources 数组更新不会重置编辑。
  useEffect(() => {
    if (!open || sources.length === 0) {
      cancelAi();
      sessionRef.current = null;
      return;
    }
    const previous = sessionRef.current;
    if (
      previous?.database === activeDb &&
      previous.connectionId === connectionId &&
      previous.sources.length === sources.length &&
      sources.every((source, i) => {
        const prev = previous.sources[i];
        return (
          source.id === prev.id && source.bytes === prev.bytes && source.fileName === prev.fileName
        );
      })
    )
      return;
    cancelAi();
    confirmAbortRef.current?.abort();
    sessionRef.current = { sources: sources.slice(), database: activeDb, connectionId };
    submittingRef.current = false;
    setSubmitting(false);
    const initOpts: Record<string, TxtParseOptions> = {};
    const initPresets: Record<string, string> = {};
    for (const src of sources) {
      const normalized = normalizeTxtParseOptions(src.initialOptions ?? DEFAULT_TXT_PARSE_OPTIONS);
      initOpts[src.id] = normalized;
      const matchedPreset = [...TXT_SPLIT_PRESETS, ...customPresets].find(
        p => p.options.chapterPattern === normalized.chapterPattern
      );
      initPresets[src.id] = matchedPreset
        ? matchedPreset.id
        : normalized.ruleLabel?.startsWith("AI")
          ? "ai"
          : "custom";
    }
    setActiveIndex(0);
    setOptionsById(initOpts);
    setPresetById(initPresets);
    setSelectedChapter(0);
    setAdvOpen(false);
    setAiPrompt("");
    setAiLoading(false);
    setAiExplanation(sources[0]?.initialOptions?.ruleExplanation ?? null);
  }, [open, sources, customPresets, activeDb, connectionId, cancelAi]);

  const activeSource = sources[Math.min(activeIndex, Math.max(0, sources.length - 1))] ?? null;
  const currentOptions = useMemo(() => {
    if (!activeSource) return DEFAULT_TXT_PARSE_OPTIONS;
    return optionsById[activeSource.id] ?? DEFAULT_TXT_PARSE_OPTIONS;
  }, [activeSource, optionsById]);
  const currentPresetId = activeSource ? (presetById[activeSource.id] ?? "smart") : "smart";

  const decoded = useMemo(() => {
    if (!activeSource) return { text: "", detectedEncoding: "UTF-8" };
    return decodeTxtBytes(activeSource.bytes, currentOptions.encoding);
  }, [activeSource, currentOptions.encoding]);

  const [splitResult, setSplitResult] = useState<TxtSplitResult | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  useEffect(
    () => () => {
      confirmAbortRef.current?.abort();
    },
    [activeDb, connectionId]
  );
  useEffect(() => {
    if (!open || !activeSource) {
      setSplitResult(null);
      setPreviewPending(false);
      confirmAbortRef.current?.abort();
      return;
    }
    const controller = new AbortController();
    setPreviewPending(true);
    setPreviewError(null);
    const timer = setTimeout(() => {
      void splitTxtInWorker(
        decoded.text,
        currentOptions,
        decoded.detectedEncoding,
        controller.signal
      )
        .then(result => {
          if (!controller.signal.aborted) setSplitResult(result);
        })
        .catch(error => {
          if (!controller.signal.aborted)
            setPreviewError(error instanceof Error ? error.message : "TXT 预览失败");
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewPending(false);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, activeSource, decoded.text, decoded.detectedEncoding, currentOptions]);

  const chapters = splitResult?.chapters ?? [];
  const safeChapterIndex = Math.min(selectedChapter, Math.max(0, chapters.length - 1));
  const activeChapter = chapters[safeChapterIndex] ?? null;

  const updateCurrentOptions = useCallback(
    (patch: Partial<TxtParseOptions>, nextPresetId?: string) => {
      if (!activeSource || submittingRef.current) return;
      cancelAi();
      setAiLoading(false);
      setAiExplanation(null);
      setOptionsById(prev => ({
        ...prev,
        [activeSource.id]: normalizeTxtParseOptions({
          ...(prev[activeSource.id] ?? DEFAULT_TXT_PARSE_OPTIONS),
          ...patch,
        }),
      }));
      if (nextPresetId !== undefined) {
        setPresetById(prev => ({ ...prev, [activeSource.id]: nextPresetId }));
      }
      setSelectedChapter(0);
    },
    [activeSource, cancelAi]
  );

  const encodingSelectOptions = useMemo(
    () => [
      {
        value: "auto" as TxtEncodingOption,
        label: `编码：自动 (${decoded.detectedEncoding})`,
      },
      ...ENCODING_OPTIONS_BASE,
    ],
    [decoded.detectedEncoding]
  );

  const allPresets = useMemo(() => [...TXT_SPLIT_PRESETS, ...customPresets], [customPresets]);

  const runAiSplit = useCallback(
    async (promptOverride?: string) => {
      if (!activeSource || aiAbortRef.current || submittingRef.current) return;
      const session = sessionRef.current;
      const controller = new AbortController();
      aiAbortRef.current = controller;
      setAiLoading(true);
      setAiExplanation("正在采样书首、书末与全书短行，生成分章规则…");

      const promptToUse = promptOverride !== undefined ? promptOverride : aiPrompt;
      const previousSummary = splitResult
        ? {
            pattern: currentOptions.chapterPattern,
            chapterCount: splitResult.chapters.length,
            matchedByRule: splitResult.matchedByRule,
            sampleTitles: splitResult.chapters.slice(0, 5).map(c => c.title),
          }
        : null;

      try {
        const res = await generateTxtSplitRuleWithAi({
          fileName: activeSource.fileName,
          text: decoded.text,
          encoding: currentOptions.encoding,
          userPrompt: promptToUse,
          previous: promptToUse.trim() ? previousSummary : null,
          mainDbName: activeDb,
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          res.aborted ||
          aiAbortRef.current !== controller ||
          sessionRef.current !== session ||
          getDatabaseConnection(activeDb)?.connectionId !== connectionId
        )
          return;
        if (!res.ok || !res.options) {
          setAiExplanation(null);
          toast.error(res.error || "AI 分章生成失败");
          return;
        }
        aiAbortRef.current = null;
        updateCurrentOptions(res.options, "ai");
        setAiExplanation(res.explanation ?? res.options.ruleExplanation ?? null);
        toast.success(`已生成规则：${res.options.ruleLabel ?? "AI 分章"}`);
      } finally {
        if (aiAbortRef.current === controller) {
          aiAbortRef.current = null;
          setAiLoading(false);
        }
      }
    },
    [
      activeSource,
      aiPrompt,
      splitResult,
      currentOptions,
      decoded.text,
      activeDb,
      connectionId,
      updateCurrentOptions,
    ]
  );

  const handleSaveCustomPreset = () => {
    if (submittingRef.current) return;
    cancelAi();
    setAiLoading(false);
    const rawName = (currentOptions.ruleLabel || "自定义规则").replace(/^AI\s*[·:]\s*/i, "").trim();
    const label = rawName.slice(0, 12) || "自定义规则";
    const id = `custom-${Date.now()}`;
    addCustomPreset({
      id,
      label,
      options: {
        chapterPattern: currentOptions.chapterPattern,
        maxHeadingLength: currentOptions.maxHeadingLength,
        maxChapterChars: currentOptions.maxChapterChars,
        skipLeadingToc: currentOptions.skipLeadingToc,
        ruleLabel: label,
        ruleExplanation: currentOptions.ruleExplanation,
      },
    });
    if (activeSource) {
      setPresetById(prev => ({ ...prev, [activeSource.id]: id }));
    }
    toast.success(`已保存为常用预设「${label}」`);
  };

  const handleConfirm = async (applyCurrentToAll = false) => {
    if (!activeSource || submittingRef.current) return;
    const session = sessionRef.current;
    cancelAi();
    setAiLoading(false);
    submittingRef.current = true;
    const controller = new AbortController();
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = controller;
    setSubmitting(true);
    try {
      const finalOptions: Record<string, TxtParseOptions> = {};
      const finalCounts: Record<string, number> = {};
      for (const src of sources) {
        const opt = applyCurrentToAll
          ? normalizeTxtParseOptions({
              ...currentOptions,
              encoding: optionsById[src.id]?.encoding ?? "auto",
            })
          : normalizeTxtParseOptions(optionsById[src.id] ?? DEFAULT_TXT_PARSE_OPTIONS);
        finalOptions[src.id] = opt;
        const { text, detectedEncoding } = decodeTxtBytes(src.bytes, opt.encoding);
        const split = await splitTxtInWorker(text, opt, detectedEncoding, controller.signal);
        if (split.regexError) throw new Error(`${src.fileName}: ${split.regexError}`);
        finalCounts[src.id] = split.chapters.length;
      }
      controller.signal.throwIfAborted();
      if (sessionRef.current !== session) return;
      await onConfirm({
        optionsById: finalOptions,
        chapterCountById: finalCounts,
        applyToAll: applyCurrentToAll,
      });
    } catch (error) {
      if (!controller.signal.aborted && sessionRef.current === session)
        toast.error(error instanceof Error ? error.message : "分章规则保存失败");
    } finally {
      if (confirmAbortRef.current === controller) confirmAbortRef.current = null;
      if (sessionRef.current === session) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  };

  const isFromAiOrCustom = currentPresetId === "ai" || currentPresetId === "custom";

  return (
    <Dialog
      open={open && Boolean(activeSource)}
      onOpenChange={next => {
        if (!next) {
          aiAbortRef.current?.abort();
          onClose();
        }
      }}
      title={mode === "resplit" ? "调整 TXT 分章规则" : "TXT 导入与分章设置"}
      width={760}
      height={564}
      locked={submitting}
      header={
        activeSource ? (
          <div className="border-line-2 flex items-center justify-between gap-3 border-b px-5 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <span className="bg-ok-soft text-ok shrink-0 rounded-[5px] px-1.5 py-0.5 text-[10px] font-bold tracking-wider">
                TXT
              </span>
              <h3 className="text-ink-1 truncate text-[14.5px] font-semibold">
                {mode === "resplit" ? `调整分章 · ${activeSource.fileName}` : activeSource.fileName}
              </h3>
              <span className="text-ink-3 shrink-0 text-[12px]">
                {formatBytes(activeSource.bytes.byteLength)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {sources.length > 1 && (
                <Select<string>
                  size="sm"
                  value={activeSource.id}
                  onValueChange={nextId => {
                    const idx = sources.findIndex(s => s.id === nextId);
                    if (idx >= 0 && !submittingRef.current) {
                      cancelAi();
                      setAiLoading(false);
                      setActiveIndex(idx);
                      setSelectedChapter(0);
                      setAiExplanation(optionsById[nextId]?.ruleExplanation ?? null);
                    }
                  }}
                  options={sources.map((src, i) => ({
                    value: src.id,
                    label: `${i + 1}/${sources.length} ${src.fileName}`,
                  }))}
                  className="w-[180px]"
                  aria-label="切换预览 TXT 文件"
                />
              )}
              <Select<TxtEncodingOption>
                size="sm"
                value={currentOptions.encoding}
                onValueChange={nextEnc => updateCurrentOptions({ encoding: nextEnc })}
                options={encodingSelectOptions}
                className="w-[172px]"
                aria-label="选择 TXT 文件编码"
              />
            </div>
          </div>
        ) : undefined
      }
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          {mode === "import" && sources.length === 1 ? (
            <Checkbox
              checked={skipSingleTxtDialog}
              onChange={e => setSkipSingleTxtDialog(e.target.checked)}
              label="下次单文件 TXT 直接用默认规则导入"
            />
          ) : mode === "import" && sources.length > 1 ? (
            <span className="text-ink-3 text-[12px]">
              共 {sources.length} 份 TXT，可切换顶部文件分别预览或一套规则应用全部
            </span>
          ) : (
            <span className="text-ink-3 text-[12px]">
              确认后将更新分章规则并自动重建本书 AI 索引
            </span>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>
              取消
            </Button>
            {mode === "import" && sources.length > 1 && (
              <Button
                variant="secondary"
                size="sm"
                loading={submitting}
                disabled={previewPending || Boolean(previewError || splitResult?.regexError)}
                onClick={() => void handleConfirm(true)}
              >
                当前规则应用全部 ({sources.length})
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={previewPending || Boolean(previewError || splitResult?.regexError)}
              onClick={() => void handleConfirm(false)}
            >
              {mode === "resplit"
                ? `应用新规则（${chapters.length} 章）`
                : sources.length > 1
                  ? `导入全部（${sources.length} 本）`
                  : `确认导入（${chapters.length} 章）`}
            </Button>
          </div>
        </div>
      }
    >
      {(previewPending || previewError) && (
        <div role="status" className="text-ink-3 px-5 py-1 text-[12px]">
          {previewError ?? "正在更新分章预览…"}
        </div>
      )}
      {/* 事后重分章已有标注的风险提示 */}
      {mode === "resplit" && annotationCount > 0 && (
        <div className="bg-warn-soft text-warn border-line-2 flex items-center gap-2 border-b px-5 py-2 text-[12px]">
          <AlertTriangle size={14} className="shrink-0" />
          <span>
            本书已有 <strong>{annotationCount}</strong> 条标注：重新分章会变更章节序号并重建 AI
            索引，旧划线将通过原文前后文自动尝试重定位。
          </span>
        </div>
      )}

      {/* 上半区：通透暖白纸面规则控制条 */}
      <div className="bg-surface border-line-2 flex flex-col gap-2.5 border-b px-5 py-3">
        {/* 预设行 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {allPresets.map(preset => {
              const active = currentPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    updateCurrentOptions(
                      {
                        chapterPattern: preset.options.chapterPattern,
                        maxHeadingLength: preset.options.maxHeadingLength,
                        maxChapterChars: preset.options.maxChapterChars,
                        skipLeadingToc: preset.options.skipLeadingToc,
                        ruleLabel: preset.options.ruleLabel ?? preset.label,
                        ruleExplanation: preset.options.ruleExplanation,
                      },
                      preset.id
                    );
                    setAiExplanation(null);
                  }}
                  className={cn(
                    "h-[26px] rounded-[7px] border px-2.5 text-[12px] transition-colors",
                    active
                      ? "bg-selected text-accent-text border-transparent font-medium"
                      : "border-line-2 text-ink-2 hover:bg-hover hover:text-ink-1 bg-transparent"
                  )}
                >
                  {preset.id.startsWith("custom-") ? `★ ${preset.label}` : preset.label}
                </button>
              );
            })}
            {currentPresetId === "ai" && (
              <span className="bg-selected text-accent-text inline-flex h-[26px] items-center gap-1 rounded-[7px] px-2.5 text-[12px] font-medium">
                <Sparkles size={11} />
                {currentOptions.ruleLabel || "AI 规则"}
              </span>
            )}
          </div>
          <span className="text-ink-3 text-[11.5px]">
            {currentPresetId === "ai"
              ? "规则已由 AI 生成，可直接查看或微调"
              : "选择预设或让 AI 按正文风格生成分章"}
          </span>
        </div>

        {/* 单行轻量 AI 输入条 + AI 自动识别 */}
        <div className="flex items-center gap-2">
          <div className="border-line-1 focus-within:border-accent bg-surface flex h-[34px] min-w-0 flex-1 items-center gap-1.5 rounded-[9px] border pr-1 pl-2.5 transition-colors">
            <Sparkles size={13} className="text-accent-text shrink-0" />
            <input
              type="text"
              value={aiPrompt}
              onChange={e => setAiPrompt(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void runAiSplit(aiPrompt);
                }
              }}
              placeholder="用白话告诉 AI 分章风格，如「按【年份】分、跳过开头目录」…"
              className="text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
            />
            <button
              type="button"
              disabled={aiLoading}
              onClick={() => void runAiSplit(aiPrompt)}
              className="bg-hover text-ink-2 hover:bg-accent-soft hover:text-accent-text h-[26px] shrink-0 rounded-[6px] px-2.5 text-[12px] font-medium transition-colors disabled:opacity-50"
            >
              生成
            </button>
          </div>
          <button
            type="button"
            disabled={aiLoading}
            onClick={() => void runAiSplit("")}
            className="bg-accent-soft text-accent-text hover:bg-accent hover:text-ink-inverse inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-[9px] border border-[color-mix(in_srgb,var(--tau-accent)_28%,transparent)] px-3 text-[12px] font-medium transition-colors disabled:opacity-55"
          >
            <Sparkles size={12} />
            {aiLoading ? "分析样本中…" : "AI 自动识别"}
          </button>
        </div>

        {/* AI 一行式解释或淡雅示例引导 */}
        {aiExplanation ? (
          <div
            className={cn(
              "text-[11.5px] leading-relaxed",
              aiLoading ? "text-accent-text" : "text-ink-2"
            )}
          >
            ✦ {aiExplanation}
          </div>
        ) : (
          <div className="text-ink-3 flex flex-wrap items-center gap-1.5 text-[11.5px]">
            <span>试试：</span>
            {QUICK_AI_HINTS.map((hint, idx) => (
              <span key={hint} className="inline-flex items-center gap-1.5">
                {idx > 0 && <span>·</span>}
                <button
                  type="button"
                  disabled={aiLoading}
                  onClick={() => {
                    setAiPrompt(hint);
                    void runAiSplit(hint);
                  }}
                  className="text-ink-2 hover:text-accent-text hover:bg-accent-soft rounded px-1 py-0.5 transition-colors"
                >
                  {hint}
                </button>
              </span>
            ))}
          </div>
        )}

        {/* 始终透明可见的当前/AI 识别规则条 */}
        <div
          className={cn(
            "bg-surface flex min-w-0 items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1.5 text-[11.5px]",
            currentPresetId === "ai"
              ? "border-[color-mix(in_srgb,var(--tau-accent)_32%,transparent)]"
              : "border-line-2"
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={cn(
                "shrink-0 text-[10.5px] font-semibold",
                currentPresetId === "ai" ? "text-accent-text" : "text-ink-3"
              )}
            >
              {currentPresetId === "ai" ? "✦ 识别规则" : "当前规则"}
            </span>
            <code
              className="bg-hover text-ink-1 min-w-0 flex-1 truncate rounded-[5px] px-1.5 py-0.5 font-mono text-[11px]"
              title={currentOptions.chapterPattern || "纯按段落字数切分"}
            >
              {currentOptions.chapterPattern.trim()
                ? `/${currentOptions.chapterPattern.trim()}/i`
                : `无正则 · 纯按段落边界切分（约 ${currentOptions.maxChapterChars} 字/节）`}
            </code>
            {currentOptions.skipLeadingToc && (
              <span className="text-ink-3 shrink-0 text-[11px]">跳过目录</span>
            )}
            <span className="text-ink-3 shrink-0 text-[11px]">
              标题 ≤{currentOptions.maxHeadingLength}字
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {isFromAiOrCustom && (
              <button
                type="button"
                onClick={handleSaveCustomPreset}
                className="text-accent-text hover:bg-accent-soft inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] font-medium"
              >
                <Star size={11} />
                存为预设
              </button>
            )}
            <button
              type="button"
              onClick={() => setAdvOpen(v => !v)}
              className={cn(
                "text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11.5px]",
                advOpen && "bg-hover text-ink-1"
              )}
            >
              {advOpen ? "收起" : "编辑"}
              {advOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          </div>
        </div>

        {/* 展开后的精细正则与参数编辑 */}
        {advOpen && (
          <div className="border-line-2 flex flex-col gap-2 border-t border-dashed pt-2">
            <div className="grid grid-cols-[minmax(0,1fr)_92px_108px] items-end gap-2">
              <label className="text-ink-3 flex flex-col gap-1 text-[11px]">
                <span>章标题正则（逐行匹配，留空按字数切分）</span>
                <Input
                  size="sm"
                  value={currentOptions.chapterPattern}
                  aria-invalid={Boolean(splitResult?.regexError)}
                  onChange={e =>
                    updateCurrentOptions(
                      { chapterPattern: e.target.value, ruleLabel: "自定义正则" },
                      "custom"
                    )
                  }
                  className={cn(
                    "font-mono text-[11.5px]",
                    splitResult?.regexError && "border-danger bg-danger-soft/40"
                  )}
                />
              </label>
              <label className="text-ink-3 flex flex-col gap-1 text-[11px]">
                <span>标题上限(字)</span>
                <Input
                  size="sm"
                  type="number"
                  min={12}
                  max={120}
                  value={String(currentOptions.maxHeadingLength)}
                  onChange={e =>
                    updateCurrentOptions(
                      { maxHeadingLength: Number(e.target.value) || 48 },
                      currentPresetId
                    )
                  }
                  className="font-mono text-[11.5px]"
                />
              </label>
              <label className="text-ink-3 flex flex-col gap-1 text-[11px]">
                <span>切分上限(字)</span>
                <Input
                  size="sm"
                  type="number"
                  min={1000}
                  max={100000}
                  step={1000}
                  value={String(currentOptions.maxChapterChars)}
                  onChange={e =>
                    updateCurrentOptions(
                      { maxChapterChars: Number(e.target.value) || 20000 },
                      currentPresetId
                    )
                  }
                  className="font-mono text-[11.5px]"
                />
              </label>
            </div>
            <Checkbox
              checked={Boolean(currentOptions.skipLeadingToc)}
              onChange={e => updateCurrentOptions({ skipLeadingToc: e.target.checked })}
              label="跳过开头目录区（防止目录页短行被误切为空章）"
            />
          </div>
        )}
      </div>

      {/* 下半区：实时目录 + 正文预览（统一暖白纸面） */}
      <div className="bg-surface flex min-h-0 flex-1 flex-col">
        <div className="border-line-2 text-ink-3 flex items-center justify-between gap-2 border-b px-5 py-1.5 text-[11.5px]">
          <span>
            实时目录预览：共识别{" "}
            <strong className="text-ink-1 font-semibold">{chapters.length} 章</strong> · 全文{" "}
            {splitResult ? splitResult.totalChars.toLocaleString() : 0} 字
            {splitResult?.skippedTocLines
              ? ` · 已跳过开头 ${splitResult.skippedTocLines} 行目录`
              : ""}
          </span>
          <span>{splitResult?.matchedByRule ? "按规则切分" : "按段落字数切分"}</span>
        </div>

        {splitResult?.regexError && (
          <div className="bg-danger-soft text-danger border-line-2 border-b px-5 py-1.5 text-[12px]">
            正则表达式有误：{splitResult.regexError}
          </div>
        )}

        {!splitResult?.regexError &&
          splitResult &&
          !splitResult.matchedByRule &&
          currentOptions.chapterPattern.trim() && (
            <div className="bg-warn-soft text-warn border-line-2 flex items-center justify-between gap-2 border-b px-5 py-1.5 text-[12px]">
              <span>当前正则未匹配到章节标题，已回退按段落字数切分。</span>
              <button
                type="button"
                disabled={aiLoading}
                onClick={() => void runAiSplit("")}
                className="text-accent-text font-medium hover:underline"
              >
                ✦ 让 AI 自动识别
              </button>
            </div>
          )}

        <div className="grid min-h-0 flex-1 grid-cols-[224px_minmax(0,1fr)]">
          <div className="border-line-2 flex flex-col gap-0.5 overflow-y-auto border-r p-2">
            {chapters.slice(0, 500).map((ch, idx) => (
              <button
                key={`${ch.index}-${ch.title}`}
                type="button"
                onClick={() => setSelectedChapter(idx)}
                className={cn(
                  "flex w-full items-baseline justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition-colors",
                  idx === safeChapterIndex
                    ? "bg-selected text-accent-text font-medium"
                    : "text-ink-2 hover:bg-hover hover:text-ink-1"
                )}
              >
                <span className="min-w-0 truncate">
                  {idx + 1}. {ch.title}
                </span>
                <span className="text-ink-3 shrink-0 text-[10.5px]">
                  {ch.charCount >= 10000
                    ? `${(ch.charCount / 10000).toFixed(1)}万`
                    : `${ch.charCount}字`}
                </span>
              </button>
            ))}
            {chapters.length > 500 && (
              <div className="text-ink-3 px-2.5 py-2 text-center text-[11px]">
                仅预览前 500 章（全书共 {chapters.length} 章）
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-5 py-3.5">
            {activeChapter ? (
              <>
                <div className="border-line-2 flex items-center justify-between gap-2 border-b pb-2">
                  <span className="text-ink-1 truncate text-[14px] font-semibold">
                    {activeChapter.title}
                  </span>
                  <span className="bg-ok-soft text-ok shrink-0 rounded-full px-2 py-0.5 text-[10.5px]">
                    {activeChapter.hitLine ? "标题命中" : "段落切分"}
                  </span>
                </div>
                {activeChapter.hitLine && (
                  <div className="bg-accent-soft text-accent-text self-start rounded-[5px] px-2 py-0.5 text-[12px] font-semibold">
                    {activeChapter.hitLine}
                  </div>
                )}
                <div className="text-ink-1 text-[13px] leading-[1.82] whitespace-pre-wrap">
                  {activeChapter.text.slice(0, 1400)}
                  {activeChapter.text.length > 1400 ? "\n……" : ""}
                </div>
              </>
            ) : (
              <div className="text-ink-3 text-[12px]">无预览内容</div>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
