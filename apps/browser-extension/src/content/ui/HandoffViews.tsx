/**
 * 伴读面板内的「送到 Tau PDF 阅读器」（学术摘要页）与「送到 Tau 视频笔记」（B 站 / YouTube / 直链）
 * 栈式子视图：沿用 ClipView 视觉规范，全部下拉与开关使用 @tau/ui 组件，不使用系统原生 select。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, FileText, Play, Plug, X } from "lucide-react";
import {
  COMPANION_METHODS,
  type PdfImportMode,
  type PdfImportResult,
  type PdfInspectResult,
  type VideoImportResult,
  type VideoInspectResult,
} from "@tau/shared/browser-companion";
import { Button, cn, IconButton, Select, Switch, type SelectOption } from "@tau/ui";
import { handoffErrorText, handoffTranslator, useHandoffI18n } from "../../handoff/i18n";
import { hostSupportsMethod, isUnsupportedMethodError } from "../../shared/compat";
import { detectVideoPlatform, formatTimestamp, inferPdfFileName } from "../../shared/media";
import { noteDraftKey, notePendingKey } from "../../shared/note-storage";
import { usePdfHandoff } from "../../shared/pdf-handoff";
import { markdownToNodes } from "../../note/markdown";
import { storageGet } from "../../shared/chrome-storage";
import { isEmptyNote, loadNoteSnapshot } from "../../note/draft";
import type { Descendant } from "slate";
import { findAcademicPdfMeta, getPrimaryVideoSnapshot } from "../page/media";
import { showToast, useCompanion } from "../state/store";
import { useController, useEscLayer } from "./context";

const ROOT_PARENT_VALUE = "__root__";
const MAX_TAGS = 20;
const MAX_TAG_CHARS = 50;

const normalizeTag = (raw: string): string =>
  raw.trim().replace(/^#+/, "").trim().slice(0, MAX_TAG_CHARS);

/** 学术摘要页（含 citation_pdf_url）在伴读面板内的 PDF 送入子视图 */
export function PdfHandoffView({
  onStartDrag,
}: {
  onStartDrag: (event: React.PointerEvent) => void;
}) {
  const { t } = useHandoffI18n();
  const controller = useController();
  const statusObj = useCompanion(state => state.status);
  const status = statusObj.state;
  useCompanion(state => state.layoutVersion);
  const online = status === "ready";

  const academic = findAcademicPdfMeta(document);
  const pdfUrl = academic?.pdfUrl ?? "";
  const readPdfState = useCallback((url: string) => controller.pdfImportState(url), [controller]);
  const task = usePdfHandoff(pdfUrl, readPdfState);
  const running = task?.state === "running";
  const active = useRef(true);
  const currentPdfUrl = useRef(pdfUrl);
  currentPdfUrl.current = pdfUrl;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const [fileName, setFileName] = useState(() =>
    inferPdfFileName(pdfUrl, academic?.title || document.title)
  );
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
    online && (inspectUnsupported || !hostSupportsMethod(statusObj, COMPANION_METHODS.pdfInspect));

  useEscLayer(true, () => controller.closeHandoff());

  useEffect(() => {
    setFileName(inferPdfFileName(pdfUrl, academic?.title || document.title));
  }, [pdfUrl, academic?.title]);

  useEffect(() => {
    if (!online || !pdfUrl) {
      setInspect(null);
      setInspectUnsupported(false);
      return;
    }
    if (!hostSupportsMethod(statusObj, COMPANION_METHODS.pdfInspect)) {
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
    void controller
      .callRpc<PdfInspectResult>(COMPANION_METHODS.pdfInspect, { url: pdfUrl })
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
  }, [online, statusObj, pdfUrl, controller, task?.state, checkVersion]);

  const addTag = (raw: string) => {
    const clean = normalizeTag(raw);
    if (!clean || tags.includes(clean) || tags.length >= MAX_TAGS) return;
    setTags(prev => [...prev, clean]);
  };

  const recentSuggestions = useMemo(
    () => (inspect?.recentTags ?? []).filter(tag => !tags.includes(tag)).slice(0, 6),
    [inspect, tags]
  );

  const openExisting = async () => {
    if (!inspect?.existing) return;
    try {
      await controller.callRpc(COMPANION_METHODS.pdfOpen, {
        pdfId: inspect.existing.id,
        connectionId: inspect.connectionId,
      });
      showToast(handoffTranslator.t("pdf.opened"));
    } catch (error) {
      showToast(handoffErrorText(error, "pdf.failed"));
    }
  };

  const submit = async () => {
    if (!online || !pdfUrl || !inspect || submitting || running) return;
    const pendingTag = normalizeTag(tagDraft);
    const submitTags =
      pendingTag && !tags.includes(pendingTag) && tags.length < MAX_TAGS
        ? [...tags, pendingTag]
        : tags;
    setSubmitting(true);
    try {
      setDownloading(mode === "upload");
      const result = await controller.callRpc<PdfImportResult>(COMPANION_METHODS.pdfImport, {
        url: pdfUrl,
        connectionId: inspect.connectionId,
        fileName: fileName.trim() || inferPdfFileName(pdfUrl, academic?.title),
        mode,
        ...(submitTags.length ? { tags: submitTags } : {}),
      });
      if (!active.current || currentPdfUrl.current !== pdfUrl) return;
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
      showToast(handoffTranslator.t("pdf.done"));
    } catch (error) {
      if (active.current) showToast(handoffErrorText(error, "pdf.failed"));
    } finally {
      setDownloading(false);
      setSubmitting(false);
    }
  };

  const existing = inspect?.existing ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className="border-line-2 flex cursor-move items-center gap-2 border-b px-3.5 py-3 select-none"
        onPointerDown={onStartDrag}
      >
        <IconButton
          aria-label={t("back")}
          className="size-7"
          onClick={() => controller.closeHandoff()}
        >
          <ArrowLeft size={15} strokeWidth={1.8} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <div className="text-tau-body text-ink-1 truncate font-semibold">{t("pdf.title")}</div>
          <div className="text-tau-micro text-ink-3 truncate">{pdfUrl}</div>
        </div>
        <span className="bg-accent-soft text-accent-text grid size-7 flex-none place-items-center rounded-lg">
          <FileText size={14} strokeWidth={1.9} />
        </span>
      </header>

      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5 text-xs">
        {!online ? (
          <div className="border-line-1 bg-page rounded-tau-md space-y-2.5 border p-3.5">
            <div className="text-ink-1 font-medium">{t("pdf.offlineTitle")}</div>
            <p className="text-ink-2 leading-relaxed">{t("pdf.offlineBody")}</p>
            <Button size="sm" variant="primary" onClick={() => controller.openTau()}>
              {t("pdf.openTauConnect")}
            </Button>
          </div>
        ) : unsupported ? (
          <div className="border-line-1 bg-page rounded-tau-md space-y-2.5 border p-3.5">
            <div className="text-ink-1 font-medium">{t("pdf.unsupportedTitle")}</div>
            <p className="text-ink-2 leading-relaxed">{t("pdf.unsupportedBody")}</p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard
                  .writeText(pdfUrl)
                  .then(() => showToast(t("pdf.copiedUrl")))
                  .catch(() => undefined);
              }}
            >
              {t("pdf.copyUrl")}
            </Button>
          </div>
        ) : (
          <>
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
                <p className="text-ink-1 truncate text-[11px]">{existing.fileName}</p>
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
                      onClick={() => setTags(prev => prev.filter(item => item !== tag))}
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
                      setTags(prev => prev.slice(0, -1));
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
          </>
        )}
      </div>

      {online && (
        <footer className="border-line-2 flex items-center justify-end gap-2 border-t px-4 py-3">
          <Button
            size="sm"
            variant="primary"
            loading={submitting || running}
            disabled={loading || !inspect || !pdfUrl || !fileName.trim()}
            onClick={() => void submit()}
          >
            <span>{downloading || running ? t("pdf.downloading") : t("pdf.submit")}</span>
            {!submitting && <ArrowUpRight size={13} strokeWidth={1.9} />}
          </Button>
        </footer>
      )}
    </div>
  );
}

/** B 站 / YouTube / 直链视频页：送到 Tau 视频笔记子视图 */
export function VideoHandoffView({
  onStartDrag,
}: {
  onStartDrag: (event: React.PointerEvent) => void;
}) {
  const { t } = useHandoffI18n();
  const controller = useController();
  const statusObj = useCompanion(state => state.status);
  const status = statusObj.state;
  const pageUrl = useCompanion(state => state.pageUrl) || location.href;
  const online = status === "ready";
  const platform = detectVideoPlatform(pageUrl);

  const [title, setTitle] = useState(() => document.title || location.hostname);
  const titleEdited = useRef(false);
  const metadataVersion = useCompanion(state => state.layoutVersion);
  useEffect(() => {
    if (!titleEdited.current) setTitle(document.title || location.hostname);
  }, [metadataVersion]);
  const [inspect, setInspect] = useState<VideoInspectResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [projectId, setProjectId] = useState<number | undefined>(undefined);
  const [parentByProject, setParentByProject] = useState<Record<number, string>>({});
  const [hasDraftNote, setHasDraftNote] = useState(false);
  const [syncNote, setSyncNote] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [inspectUnsupported, setInspectUnsupported] = useState(false);
  const [checkVersion, setCheckVersion] = useState(0);
  const unsupported =
    online &&
    (inspectUnsupported || !hostSupportsMethod(statusObj, COMPANION_METHODS.videoInspect));
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const videoSnap = getPrimaryVideoSnapshot(document);

  useEscLayer(true, () => controller.closeHandoff());

  const readNote = useCallback(
    () => loadNoteSnapshot({ get: storageGet }, pageUrl, markdownToNodes),
    [pageUrl]
  );

  useEffect(() => {
    let cancelled = false;
    setTitle(document.title || location.hostname);
    setProjectId(undefined);
    setParentByProject({});
    const refresh = () =>
      void readNote()
        .then(draft => {
          if (!cancelled) setHasDraftNote(!isEmptyNote(draft));
        })
        .catch(error => {
          if (!cancelled) showToast(handoffErrorText(error, "video.failed"));
        });
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && (changes[noteDraftKey(pageUrl)] || changes[notePendingKey(pageUrl)]))
        refresh();
    };
    refresh();
    chrome.storage.onChanged.addListener(changed);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [pageUrl, readNote]);

  useEffect(() => {
    if (!online || !pageUrl) {
      setInspect(null);
      setInspectUnsupported(false);
      return;
    }
    if (!hostSupportsMethod(statusObj, COMPANION_METHODS.videoInspect)) {
      setInspect(null);
      setInspectError("");
      setInspectUnsupported(true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setInspect(null);
    setLoading(true);
    setInspectError("");
    setInspectUnsupported(false);
    void controller
      .callRpc<VideoInspectResult>(COMPANION_METHODS.videoInspect, { url: pageUrl })
      .then(result => {
        if (cancelled) return;
        setInspect(result);
        setInspectError(result.providerError ?? "");
        setProjectId(prev =>
          prev && result.projects.some(item => item.id === prev) ? prev : result.projects[0]?.id
        );
      })
      .catch(error => {
        if (!cancelled) {
          setInspect(null);
          if (isUnsupportedMethodError(error)) {
            setInspectUnsupported(true);
            setInspectError("");
          } else {
            setInspectError(handoffErrorText(error, "video.failed"));
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [online, statusObj, pageUrl, controller, checkVersion]);

  const selectedProject = useMemo(
    () => inspect?.projects.find(item => item.id === projectId) ?? inspect?.projects[0],
    [inspect, projectId]
  );

  const parentOptions = useMemo<SelectOption<string>[]>(() => {
    const base: SelectOption<string>[] = [
      {
        value: ROOT_PARENT_VALUE,
        label: t("video.parentRoot"),
        searchText: t("video.parentRoot"),
      },
    ];
    for (const item of selectedProject?.parents ?? []) {
      base.push({
        value: String(item.id),
        searchText: item.title || t("video.untitled"),
        label: (
          <span
            className="inline-flex min-w-0 items-center gap-1.5"
            style={{ paddingLeft: `${item.depth * 12}px` }}
          >
            <span className="text-ink-3 select-none">└</span>
            <span className="truncate">{item.title || t("video.untitled")}</span>
          </span>
        ),
      });
    }
    return base;
  }, [selectedProject, t]);

  const currentParentValue =
    (selectedProject ? parentByProject[selectedProject.id] : undefined) ?? ROOT_PARENT_VALUE;

  const canImport = Boolean(
    inspect && !inspect.providerError && (inspect.provider || inspect.isDirectVideo)
  );
  const needsPlugin = Boolean(
    inspect && !inspect.providerError && !inspect.provider && !inspect.isDirectVideo
  );

  const openExisting = async (item: { projectId: number; itemId: number }) => {
    try {
      await controller.callRpc(COMPANION_METHODS.videoOpen, {
        projectId: item.projectId,
        itemId: item.itemId,
        connectionId: inspect?.connectionId,
      });
      showToast(handoffTranslator.t("video.opened"));
    } catch (error) {
      showToast(handoffErrorText(error, "video.failed"));
    }
  };

  const openPlugins = async () => {
    try {
      await controller.callRpc(COMPANION_METHODS.pluginsOpen, { tab: "discover" });
      showToast(handoffTranslator.t("video.openedPlugins"));
    } catch (error) {
      showToast(handoffErrorText(error, "video.failed"));
    }
  };

  const submit = async () => {
    if (!online || !inspect || !canImport || !selectedProject || submitting) return;
    setSubmitting(true);
    try {
      let noteNodes: Descendant[] | undefined;
      if (syncNote) {
        const draft = await readNote();
        if (!isEmptyNote(draft)) noteNodes = draft;
      }
      const parentProjectItemId =
        currentParentValue !== ROOT_PARENT_VALUE ? Number(currentParentValue) : undefined;
      const result = await controller.callRpc<VideoImportResult>(COMPANION_METHODS.videoImport, {
        url: pageUrl,
        connectionId: inspect.connectionId,
        title: title.trim() || document.title,
        projectId: selectedProject.id,
        ...(parentProjectItemId ? { parentProjectItemId } : {}),
        ...(noteNodes ? { noteNodes, noteTitle: title.trim() || document.title } : {}),
      });
      if (!active.current) return;
      setInspect(prev =>
        prev
          ? {
              ...prev,
              existing: [
                {
                  videoNoteId: result.videoNoteId,
                  projectId: result.projectId,
                  itemId: result.itemId,
                  projectTitle: selectedProject.title,
                  title: result.title,
                  noteCount: noteNodes ? 1 : 0,
                },
                ...prev.existing,
              ],
            }
          : prev
      );
      showToast(handoffTranslator.t("video.done"));
    } catch (error) {
      if (active.current) showToast(handoffErrorText(error, "video.failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const providerSub = inspect?.providerError
    ? location.hostname
    : inspect?.provider
      ? t("video.providerReady", { name: inspect.provider.name })
      : inspect?.isDirectVideo
        ? t("video.directReady")
        : inspect && online && !loading
          ? t("video.noPlugin")
          : location.hostname;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className="border-line-2 flex cursor-move items-center gap-2 border-b px-3.5 py-3 select-none"
        onPointerDown={onStartDrag}
      >
        <IconButton
          aria-label={t("back")}
          className="size-7"
          onClick={() => controller.closeHandoff()}
        >
          <ArrowLeft size={15} strokeWidth={1.8} />
        </IconButton>
        <div className="min-w-0 flex-1">
          <div className="text-tau-body text-ink-1 truncate font-semibold">{t("video.title")}</div>
          <div className="text-tau-micro text-ink-3 truncate">{providerSub}</div>
        </div>
        {inspect && !inspect.providerError && (
          <span
            className={cn(
              "text-tau-micro flex-none rounded-full px-2 py-0.5 font-medium",
              canImport ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"
            )}
          >
            {canImport ? t("video.badgeReady") : t("video.badgeNeedPlugin")}
          </span>
        )}
      </header>

      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5 text-xs">
        {!online ? (
          <div className="border-line-1 bg-page rounded-tau-md space-y-2.5 border p-3.5">
            <div className="text-ink-1 font-medium">{t("pdf.offlineTitle")}</div>
            <p className="text-ink-2 leading-relaxed">{t("video.noPluginBody")}</p>
            <Button size="sm" variant="primary" onClick={() => controller.openTau()}>
              {t("pdf.openTauConnect")}
            </Button>
          </div>
        ) : unsupported ? (
          <div className="border-line-1 bg-page rounded-tau-md space-y-2 border p-3.5">
            <div className="text-ink-1 font-medium">{t("video.unsupportedTitle")}</div>
            <p className="text-ink-2 leading-relaxed">{t("video.unsupportedBody")}</p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              {inspectError && (
                <p role="alert" className="text-danger text-[11px]">
                  {inspectError}
                </p>
              )}
              <Button
                size="sm"
                variant="secondary"
                loading={loading}
                disabled={submitting}
                onClick={() => setCheckVersion(value => value + 1)}
              >
                {t("recheck")}
              </Button>
            </div>
            {/* 视频摘要卡 */}
            <div className="border-line-1 bg-page rounded-tau-md flex items-center gap-2.5 border p-2.5">
              <div className="bg-ink-1 text-surface relative grid h-11 w-16 flex-none place-items-center rounded-lg">
                <Play size={16} strokeWidth={2} />
                {videoSnap.present && (
                  <span className="absolute right-1 bottom-0.5 rounded bg-black/70 px-1 font-mono text-[9px] text-white">
                    {formatTimestamp(videoSnap.currentTime)}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <input
                  type="text"
                  aria-label={t("video.titleLabel")}
                  value={title}
                  onChange={event => {
                    titleEdited.current = true;
                    setTitle(event.target.value);
                  }}
                  className="text-ink-1 focus:border-accent w-full border-b border-transparent bg-transparent text-xs font-medium outline-none"
                />
                <div className="text-ink-3 truncate text-[11px]">
                  {platform ? `${platform.toUpperCase()} · ` : ""}
                  {location.hostname}
                </div>
              </div>
            </div>

            {inspect && inspect.existing.length > 0 && (
              <div className="border-ok bg-ok-soft rounded-tau-md space-y-2 border p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ok font-medium">{t("video.existsTitle")}</span>
                  <span className="text-tau-micro text-ink-2 truncate">
                    {t("video.existsMeta", {
                      project: inspect.existing[0].projectTitle,
                      count: inspect.existing[0].noteCount,
                    })}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  className="w-full"
                  onClick={() => void openExisting(inspect.existing[0])}
                >
                  <span>{t("video.openExisting")}</span>
                  <ArrowUpRight size={13} strokeWidth={1.9} />
                </Button>
              </div>
            )}

            {needsPlugin ? (
              <div className="border-warn bg-warn-soft rounded-tau-md space-y-2.5 border p-3.5">
                <div className="text-warn flex items-center gap-1.5 font-semibold">
                  <Plug size={14} strokeWidth={1.9} />
                  <span>{t("video.noPluginTitle")}</span>
                </div>
                <p className="text-ink-2 text-[11px] leading-relaxed">{t("video.noPluginBody")}</p>
                <div className="flex items-center gap-2 pt-0.5">
                  <Button
                    size="sm"
                    variant="primary"
                    className="flex-1"
                    onClick={() => void openPlugins()}
                  >
                    <span>{t("video.openPlugins")}</span>
                    <ArrowUpRight size={13} strokeWidth={1.9} />
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      controller.closeHandoff();
                      controller.setTab("note");
                    }}
                  >
                    {t("video.useNoteTimestamps")}
                  </Button>
                </div>
              </div>
            ) : (
              inspect && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <span className="text-ink-2 block text-[11px] font-medium">
                      {t("video.projectLabel")}
                    </span>
                    {inspect.projects.length === 0 ? (
                      <p className="border-line-1 bg-page text-ink-3 rounded-tau-md border p-3">
                        {t("video.emptyProjects")}
                      </p>
                    ) : (
                      <div className="max-h-[168px] space-y-1.5 overflow-y-auto pr-0.5">
                        {inspect.projects.map(project => {
                          const active = selectedProject?.id === project.id;
                          return (
                            <button
                              key={project.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setProjectId(project.id)}
                              className={cn(
                                "rounded-tau-md flex w-full items-center gap-2.5 border px-3 py-2 text-left transition-colors",
                                active
                                  ? "border-accent bg-accent-soft"
                                  : "border-line-1 bg-surface hover:bg-hover"
                              )}
                            >
                              <span
                                className={cn(
                                  "grid size-3.5 flex-none place-items-center rounded-full border",
                                  active ? "border-accent" : "border-ink-3"
                                )}
                              >
                                {active && <span className="bg-accent size-2 rounded-full" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-ink-1 truncate font-medium">
                                  {project.title}
                                </div>
                                <div className="text-ink-3 text-[10px]">
                                  {t("video.projectMeta", { items: project.itemCount })}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {selectedProject && (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-ink-2 flex-none text-[11px]">
                        {t("video.parentLabel")}
                      </span>
                      <div className="min-w-0 flex-1">
                        <Select
                          size="sm"
                          aria-label={t("video.parentLabel")}
                          value={currentParentValue}
                          options={parentOptions}
                          onValueChange={next =>
                            setParentByProject(prev => ({ ...prev, [selectedProject.id]: next }))
                          }
                        />
                      </div>
                    </div>
                  )}

                  {hasDraftNote && (
                    <div className="border-line-1 bg-page rounded-tau-md flex items-center justify-between gap-3 border px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-ink-1 font-medium">{t("video.syncNoteTitle")}</div>
                        <div className="text-ink-3 text-[10px]">{t("video.syncNoteDesc")}</div>
                      </div>
                      <Switch
                        aria-label={t("video.syncNoteTitle")}
                        checked={syncNote}
                        onCheckedChange={setSyncNote}
                      />
                    </div>
                  )}
                </div>
              )
            )}
          </>
        )}
      </div>

      {online && canImport && (
        <footer className="border-line-2 flex items-center justify-between gap-2 border-t px-4 py-3">
          <span className="text-ink-3 text-[11px]">{t("video.footerHint")}</span>
          <Button
            size="sm"
            variant="primary"
            loading={submitting}
            disabled={loading || !selectedProject}
            onClick={() => void submit()}
          >
            <span>{t("video.submit")}</span>
            {!submitting && <ArrowUpRight size={13} strokeWidth={1.9} />}
          </Button>
        </footer>
      )}
    </div>
  );
}
