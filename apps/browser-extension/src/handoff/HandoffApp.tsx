/**
 * 在线 PDF 轻量送入弹窗（handoff.html）：
 * Chrome 内置 PDF 查看器不运行网页内容脚本，由后台在 PDF 标签页动态绑定此弹窗。
 * 支持「直接以链接打开」与「下载副本存进 Tau」、自动查重、轻量标签与离线唤起 Tau。
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, FileText, X } from "lucide-react";
import {
  BROWSER_COMPANION_DEEP_LINK,
  COMPANION_METHODS,
  type PdfImportMode,
  type PdfImportResult,
  type PdfInspectResult,
} from "@tau/shared/browser-companion";
import { Button, cn, ToastHost, toast } from "@tau/ui";
import { callBackground, useCompanionStatus } from "../shared/extension-page";
import { hostSupportsMethod, isUnsupportedMethodError } from "../shared/compat";
import { usePdfHandoff } from "../shared/pdf-handoff";
import { inferPdfFileName } from "../shared/media";
import { handoffErrorText, handoffTranslator, useHandoffI18n } from "./i18n";

const MAX_TAGS = 20;
const MAX_TAG_CHARS = 50;

const normalizeTag = (raw: string): string =>
  raw.trim().replace(/^#+/, "").trim().slice(0, MAX_TAG_CHARS);

const params = new URLSearchParams(location.search);
const initialUrl = params.get("url") ?? "";
const initialTitle = params.get("title") ?? "";

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

export function HandoffApp() {
  const { t } = useHandoffI18n();
  const status = useCompanionStatus();
  const online = status.state === "ready";
  const task = usePdfHandoff(initialUrl);
  const running = task?.state === "running";
  const validUrl = /^https?:\/\//i.test(initialUrl);

  const [fileName, setFileName] = useState(() => inferPdfFileName(initialUrl, initialTitle));
  const [mode, setMode] = useState<PdfImportMode>("remote");
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [inspect, setInspect] = useState<PdfInspectResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [inspectUnsupported, setInspectUnsupported] = useState(false);
  const [checkVersion, setCheckVersion] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const unsupported =
    online && (inspectUnsupported || !hostSupportsMethod(status, COMPANION_METHODS.pdfInspect));

  useEffect(() => {
    document.title = t("pdf.title");
  }, [t]);

  useEffect(() => {
    if (!online || !validUrl) {
      setInspect(null);
      setInspectUnsupported(false);
      return;
    }
    if (!hostSupportsMethod(status, COMPANION_METHODS.pdfInspect)) {
      setInspect(null);
      setInspectError("");
      setInspectUnsupported(true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setInspect(null);
    setInspectError("");
    setInspectUnsupported(false);
    setLoading(true);
    void callBackground<PdfInspectResult>(COMPANION_METHODS.pdfInspect, { url: initialUrl })
      .then(result => {
        if (!cancelled) setInspect(result);
      })
      .catch(error => {
        if (!cancelled) {
          setInspect(null);
          if (isUnsupportedMethodError(error)) {
            setInspectUnsupported(true);
            setInspectError("");
          } else {
            setInspectError(handoffErrorText(error, "pdf.failed"));
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [online, status, validUrl, task?.state, checkVersion]);

  const addTag = (raw: string) => {
    const clean = normalizeTag(raw);
    if (!clean || tags.includes(clean) || tags.length >= MAX_TAGS) return;
    setTags(prev => [...prev, clean]);
  };

  const removeTag = (tag: string) => setTags(prev => prev.filter(item => item !== tag));

  const recentSuggestions = useMemo(
    () => (inspect?.recentTags ?? []).filter(tag => !tags.includes(tag)).slice(0, 6),
    [inspect, tags]
  );

  const openTau = () => {
    window.location.assign(BROWSER_COMPANION_DEEP_LINK);
    void callBackground("connect.after-launch", undefined).catch(() => undefined);
  };

  const openExisting = async () => {
    if (!inspect?.existing) return;
    try {
      await callBackground(COMPANION_METHODS.pdfOpen, {
        pdfId: inspect.existing.id,
        connectionId: inspect.connectionId,
      });
      toast.success(handoffTranslator.t("pdf.opened"));
    } catch (error) {
      toast.error(handoffErrorText(error, "pdf.failed"));
    }
  };

  const submit = async () => {
    if (!online || !validUrl || !inspect || submitting || running) return;
    const pendingTag = normalizeTag(tagDraft);
    const submitTags =
      pendingTag && !tags.includes(pendingTag) && tags.length < MAX_TAGS
        ? [...tags, pendingTag]
        : tags;
    setSubmitting(true);
    try {
      setDownloading(mode === "upload");
      const result = await callBackground<PdfImportResult>(COMPANION_METHODS.pdfImport, {
        url: initialUrl,
        connectionId: inspect.connectionId,
        fileName: fileName.trim() || inferPdfFileName(initialUrl, initialTitle),
        mode,
        ...(submitTags.length ? { tags: submitTags } : {}),
      });
      setTagDraft("");
      setInspect(prev => ({
        connectionId: result.connectionId,
        recentTags: prev?.recentTags ?? [],
        existing: {
          id: result.pdfId,
          fileName: result.fileName,
          isLocal: result.isLocal,
          pageCount: null,
          lastPage: null,
          annotationCount: 0,
          tags: submitTags,
        },
      }));
      toast.success(handoffTranslator.t("pdf.done"));
    } catch (error) {
      toast.error(handoffErrorText(error, "pdf.failed"));
    } finally {
      setDownloading(false);
      setSubmitting(false);
    }
  };

  const existing = inspect?.existing ?? null;
  const host = hostOf(initialUrl);

  return (
    <div className="bg-surface text-ink-1 w-[360px] max-w-full">
      <header className="border-line-2 flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="bg-accent-soft text-accent-text grid size-7 flex-none place-items-center rounded-lg">
            <FileText size={15} strokeWidth={1.9} />
          </span>
          <div className="min-w-0">
            <h1 className="text-tau-body text-ink-1 truncate font-semibold">{t("pdf.title")}</h1>
            <p className="text-tau-micro text-ink-3 flex items-center gap-1.5">
              <span
                className={cn(
                  "inline-block size-1.5 flex-none rounded-full",
                  online ? "bg-ok" : "bg-warn"
                )}
              />
              <span className="truncate">
                {host ? `${host} · ` : ""}
                {online ? t("pdf.statusReady") : t("pdf.statusOffline")}
              </span>
            </p>
          </div>
        </div>
        <span className="bg-page text-ink-2 rounded px-1.5 py-0.5 font-mono text-[10px]">PDF</span>
      </header>

      {!validUrl ? (
        <div className="text-tau-meta text-ink-2 p-4">{t("pdf.invalidUrl")}</div>
      ) : !online ? (
        <div className="space-y-3 p-4 text-xs">
          <div className="border-line-1 bg-page rounded-tau-md space-y-1 border p-3">
            <p className="text-ink-1 font-medium">{t("pdf.offlineTitle")}</p>
            <p className="text-ink-2 leading-relaxed">{t("pdf.offlineBody")}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" className="flex-1" onClick={openTau}>
              {t("pdf.openTauConnect")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void callBackground("connect", undefined)}
            >
              {t("pdf.retryConnect")}
            </Button>
          </div>
        </div>
      ) : unsupported ? (
        <div className="space-y-3 p-4 text-xs">
          <div className="border-line-1 bg-page rounded-tau-md space-y-1 border p-3">
            <p className="text-ink-1 font-medium">{t("pdf.unsupportedTitle")}</p>
            <p className="text-ink-2 leading-relaxed">{t("pdf.unsupportedBody")}</p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            className="w-full"
            onClick={() => {
              void navigator.clipboard
                .writeText(initialUrl)
                .then(() => toast.success(t("pdf.copiedUrl")))
                .catch(() => undefined);
            }}
          >
            {t("pdf.copyUrl")}
          </Button>
        </div>
      ) : (
        <div className="space-y-3.5 p-4 text-xs">
          {inspectError && (
            <div className="space-y-2">
              <p role="alert" className="text-danger">
                {inspectError}
              </p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setCheckVersion(value => value + 1)}
              >
                {t("recheck")}
              </Button>
            </div>
          )}
          {task?.state === "failed" && (
            <p role="alert" className="text-danger">
              {task.error}
            </p>
          )}
          {existing && (
            <div className="border-ok bg-ok-soft rounded-tau-md space-y-2 border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ok font-medium">{t("pdf.existsTitle")}</span>
                {existing.lastPage && existing.pageCount ? (
                  <span className="text-tau-micro text-ink-2">
                    {t("pdf.progress", { last: existing.lastPage, total: existing.pageCount })}
                  </span>
                ) : null}
              </div>
              <p className="text-ink-1 truncate text-[11px]">
                {existing.fileName}
                {existing.annotationCount > 0
                  ? ` · ${t("pdf.annotations", { count: existing.annotationCount })}`
                  : ""}
              </p>
              <Button
                size="sm"
                variant="primary"
                className="w-full"
                onClick={() => void openExisting()}
              >
                <span>{t("pdf.openExisting")}</span>
                <ArrowUpRight size={13} strokeWidth={1.9} />
              </Button>
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-ink-2 text-[11px]">{t("pdf.nameLabel")}</span>
            <input
              type="text"
              value={fileName}
              placeholder={t("pdf.namePlaceholder")}
              onChange={event => setFileName(event.target.value)}
              className="border-line-1 bg-surface text-ink-1 focus:border-accent rounded-tau-sm h-8 w-full border px-2.5 text-xs outline-none"
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-ink-2 block text-[11px]">{t("pdf.modeLabel")}</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={mode === "remote"}
                onClick={() => setMode("remote")}
                className={cn(
                  "rounded-tau-md border p-2.5 text-left transition-colors",
                  mode === "remote"
                    ? "border-accent bg-accent-soft"
                    : "border-line-1 bg-surface hover:bg-hover"
                )}
              >
                <div className="text-ink-1 font-medium">{t("pdf.modeRemote")}</div>
                <div className="text-ink-3 mt-0.5 text-[10px] leading-snug">
                  {t("pdf.modeRemoteDesc")}
                </div>
              </button>
              <button
                type="button"
                aria-pressed={mode === "upload"}
                onClick={() => setMode("upload")}
                className={cn(
                  "rounded-tau-md border p-2.5 text-left transition-colors",
                  mode === "upload"
                    ? "border-accent bg-accent-soft"
                    : "border-line-1 bg-surface hover:bg-hover"
                )}
              >
                <div className="text-ink-1 font-medium">{t("pdf.modeUpload")}</div>
                <div className="text-ink-3 mt-0.5 text-[10px] leading-snug">
                  {t("pdf.modeUploadDesc")}
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ink-3 text-[11px]"># {t("pdf.tagsLabel")}</span>
              {tags.map(tag => (
                <span
                  key={tag}
                  className="bg-accent-soft text-accent-text inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                >
                  <span>{tag}</span>
                  <button
                    type="button"
                    aria-label={t("pdf.removeTag", { tag })}
                    onClick={() => removeTag(tag)}
                    className="hover:opacity-70"
                  >
                    <X size={11} strokeWidth={2} />
                  </button>
                </span>
              ))}
              <input
                type="text"
                value={tagDraft}
                placeholder={t("pdf.tagPlaceholder")}
                onChange={event => setTagDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" || event.key === ",") {
                    event.preventDefault();
                    if (tagDraft.trim()) {
                      addTag(tagDraft);
                      setTagDraft("");
                    }
                  } else if (event.key === "Backspace" && !tagDraft && tags.length > 0) {
                    removeTag(tags[tags.length - 1]);
                  }
                }}
                onBlur={() => {
                  if (tagDraft.trim()) {
                    addTag(tagDraft);
                    setTagDraft("");
                  }
                }}
                className="text-ink-1 placeholder:text-ink-3 min-w-[110px] flex-1 bg-transparent py-0.5 text-xs outline-none"
              />
            </div>
            {recentSuggestions.length > 0 && (
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                <span className="text-ink-3 flex-none text-[10px]">{t("pdf.recentTags")}</span>
                {recentSuggestions.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => addTag(tag)}
                    className="border-line-1 bg-page text-ink-2 hover:text-ink-1 flex-none rounded border px-1.5 py-0.5 text-[10px]"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-line-2 flex items-center justify-between gap-2 border-t pt-3">
            <button
              type="button"
              onClick={() => void callBackground("library.open", {})}
              className="text-ink-3 hover:text-ink-1 text-[11px]"
            >
              {t("pdf.openLibrary")}
            </button>
            <Button
              size="sm"
              variant="primary"
              loading={submitting || running}
              disabled={loading || !inspect || !fileName.trim()}
              onClick={() => void submit()}
            >
              <span>{downloading || running ? t("pdf.downloading") : t("pdf.submit")}</span>
              {!submitting && <ArrowUpRight size={13} strokeWidth={1.9} />}
            </Button>
          </div>
        </div>
      )}
      <ToastHost />
    </div>
  );
}
