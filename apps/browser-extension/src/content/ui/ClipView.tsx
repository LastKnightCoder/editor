/**
 * 伴读面板「剪藏本页」栈式子视图：
 * - 支持保存到 项目（默认，原生网页条目 + 剪藏文档 + 侧栏笔记）/ 文章 / 卡片 / Notebook；
 * - 复用 Tau 现有 AI 剪藏（后台流式、支持翻译）与 Defuddle 快速剪藏；
 * - 所有下拉选择与开关均使用 @tau/ui 组件（PortalScope 托管于 Shadow DOM），不使用系统原生 select。
 */
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  FileText,
  Folder,
  MousePointerClick,
  Plug,
  Sparkles,
  StickyNote,
  X,
  Zap,
} from "lucide-react";
import {
  COMPANION_METHODS,
  type ClipArchiveRecord,
  type ClipEngine,
  type ClipTargetKind,
} from "@tau/shared/browser-companion";
import { Button, cn, IconButton, Select, Switch, type SelectOption } from "@tau/ui";
import { hostSupportsMethod } from "../../shared/compat";
import { useClipI18n } from "../clip.i18n";
import { showToast, useCompanion } from "../state/store";
import { useController, useEscLayer } from "./context";

const TARGETS: Array<{ key: ClipTargetKind; icon: typeof Folder }> = [
  { key: "project", icon: Folder },
  { key: "article", icon: FileText },
  { key: "card", icon: StickyNote },
  { key: "notebook", icon: BookOpen },
];

const ROOT_PARENT_VALUE = "__root__";

export function ClipView({ onStartDrag }: { onStartDrag: (event: React.PointerEvent) => void }) {
  const { t, locale } = useClipI18n();
  const controller = useController();
  const statusObj = useCompanion(state => state.status);
  const status = statusObj.state;
  const pageUrl = useCompanion(state => state.pageUrl);
  const annotations = useCompanion(state => state.annotations);
  const clip = useCompanion(state => state.clip);

  const online = status === "ready";
  const unsupported =
    online && (clip.unsupported || !hostSupportsMethod(statusObj, COMPANION_METHODS.clipTargets));
  const targets = clip.targets;
  const hasLlmModel = targets?.hasLlmModel ?? false;

  const [target, setTarget] = useState<ClipTargetKind>("project");
  const [engine, setEngine] = useState<ClipEngine>("llm");
  const [title, setTitle] = useState(() => document.title || location.hostname);
  const [projectId, setProjectId] = useState<number | undefined>(undefined);
  const [parentByProject, setParentByProject] = useState<Record<number, string>>({});
  const [notebookId, setNotebookId] = useState<number | undefined>(undefined);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [translateToChinese, setTranslateToChinese] = useState(false);
  const [syncNotes, setSyncNotes] = useState(true);
  const [downloadImages, setDownloadImages] = useState(true);

  useEscLayer(clip.open && !clip.picking, () => controller.closeClip());

  // 换页时刷新默认标题
  useEffect(() => {
    setTitle(document.title || location.hostname);
    setProjectId(undefined);
    setNotebookId(undefined);
    setParentByProject({});
    setTags([]);
  }, [pageUrl, targets?.contextId]);

  // 拿到目标列表后补齐默认项目 / Notebook 及模型可用性
  useEffect(() => {
    if (!targets) return;
    if (!targets.hasLlmModel && engine === "llm") setEngine("smart");
    if (projectId === undefined && targets.projects[0]) {
      setProjectId(targets.projects[0].id);
    }
    if (notebookId === undefined || !targets.notebooks.some(item => item.id === notebookId)) {
      setNotebookId(targets.notebooks[0]?.id);
    }
  }, [targets, engine, projectId, notebookId]);

  const selectedProject = useMemo(
    () => targets?.projects.find(item => item.id === projectId) ?? targets?.projects[0],
    [targets, projectId]
  );

  const parentOptions = useMemo<SelectOption<string>[]>(() => {
    const base: SelectOption<string>[] = [
      { value: ROOT_PARENT_VALUE, label: t("project.root"), searchText: t("project.root") },
    ];
    for (const item of selectedProject?.parents ?? []) {
      base.push({
        value: String(item.id),
        searchText: item.title || t("project.untitled"),
        label: (
          <span
            className="inline-flex min-w-0 items-center gap-1.5"
            style={{ paddingLeft: `${item.depth * 12}px` }}
          >
            <span className="text-ink-3 select-none">└</span>
            <span className="truncate">{item.title || t("project.untitled")}</span>
          </span>
        ),
      });
    }
    return base;
  }, [selectedProject, t]);

  const currentParentValue =
    (selectedProject ? parentByProject[selectedProject.id] : undefined) ?? ROOT_PARENT_VALUE;

  const existingForTarget = useMemo<ClipArchiveRecord | undefined>(() => {
    const list = targets?.archives ?? [];
    if (target === "project") {
      return list.find(
        item =>
          item.target === "project" && (!selectedProject || item.containerId === selectedProject.id)
      );
    }
    if (target === "notebook") {
      return list.find(
        item => item.target === "notebook" && (!notebookId || item.containerId === notebookId)
      );
    }
    return list.find(item => item.target === target);
  }, [targets, target, selectedProject, notebookId]);

  const topArchive = clip.lastArchive ?? existingForTarget ?? targets?.archives[0] ?? null;

  const recentTagSuggestions = useMemo(() => {
    const pool = target === "card" ? (targets?.cardTags ?? []) : (targets?.articleTags ?? []);
    return pool.filter(item => !tags.includes(item)).slice(0, 6);
  }, [targets, target, tags]);

  const whereText = (record: ClipArchiveRecord): string => {
    if (record.target === "project")
      return t("where.project", { name: record.containerTitle || "" });
    if (record.target === "notebook")
      return t("where.notebook", { name: record.containerTitle || "" });
    return t(`where.${record.target}`);
  };

  const addTag = (raw: string) => {
    const next = raw.trim();
    if (!next || tags.includes(next)) return;
    setTags(prev => [...prev, next]);
  };

  const busy = Boolean(clip.submitting || clip.uploading || clip.running);
  const effectiveEngine: ClipEngine = hasLlmModel ? engine : "smart";

  const canSubmit =
    online &&
    Boolean(targets?.contextId) &&
    !busy &&
    !clip.loading &&
    (target === "project"
      ? Boolean(selectedProject)
      : target === "notebook"
        ? Boolean(notebookId ?? targets?.notebooks[0])
        : true);

  const handleSubmit = async (asNew: boolean) => {
    if (!canSubmit) return;
    const parentRaw = currentParentValue;
    const parentProjectItemId =
      target === "project" && parentRaw !== ROOT_PARENT_VALUE ? Number(parentRaw) : undefined;
    const targetProjectId = selectedProject?.id;
    const targetNotebookId = notebookId ?? targets?.notebooks[0]?.id;

    const result = await controller.clip.submit({
      title,
      target,
      engine: effectiveEngine,
      translateToChinese: effectiveEngine === "llm" && translateToChinese,
      projectId: target === "project" ? targetProjectId : undefined,
      parentProjectItemId,
      notebookId: target === "notebook" ? targetNotebookId : undefined,
      tags: target === "article" || target === "card" ? tags : undefined,
      updateEntityId: !asNew && existingForTarget ? existingForTarget.entityId : undefined,
      syncNotes:
        syncNotes && (annotations.length > 0 || (target === "project" && clip.hasDraftNote)),
      downloadImages: downloadImages && clip.imageCount > 0,
    });
    if (!result) return;
    showToast(result.status === "running" ? t("toast.submitted") : t("toast.saved"));
  };

  const handleOpenArchive = (record: ClipArchiveRecord) => {
    void controller.clip
      .openArchive({
        target: record.target,
        entityId: record.entityId,
        containerId: record.containerId,
        connectionId: record.connectionId,
      })
      .then(() => showToast(t("toast.opened")))
      .catch(() => showToast(t("toast.openFailed")));
  };

  const showSyncRow = annotations.length > 0 || (target === "project" && clip.hasDraftNote);

  const primaryLabel = clip.uploading
    ? t("action.uploading", { done: clip.uploading.done, total: clip.uploading.total })
    : clip.running
      ? t("action.running")
      : existingForTarget && !clip.lastArchive
        ? t(`action.update.${target}`)
        : t(`action.save.${target}`);

  return (
    <>
      {/* 栈式子视图顶栏 */}
      <header
        className="border-line-2 flex cursor-move items-center gap-2 border-b px-3 py-2.5 select-none"
        onPointerDown={onStartDrag}
      >
        <button
          type="button"
          onClick={() => controller.closeClip()}
          className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm text-tau-sm -ml-1 inline-flex h-7 items-center gap-1 px-1.5"
        >
          <ArrowLeft size={14} strokeWidth={1.8} />
          {t("back")}
        </button>
        <span className="bg-line-1 h-3.5 w-px" />
        <b className="text-tau-body-lg text-ink-1 min-w-0 flex-1 truncate font-semibold">
          {t("title")}
        </b>
        <span className="text-tau-sm text-ink-3 inline-flex items-center gap-1.5 px-1">
          <span className={cn("size-1.5 rounded-full", online ? "bg-ok" : "bg-ink-3")} />
        </span>
        <IconButton
          aria-label={t("back")}
          className="size-7"
          onClick={() => controller.closePanel()}
        >
          <X size={16} strokeWidth={1.8} />
        </IconButton>
      </header>

      {/* 可滚动表单区 */}
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5">
        {/* 后台 AI 剪藏进度条 */}
        {clip.running && (
          <div className="bg-accent-soft text-accent-text rounded-tau-md text-tau-sm flex items-center gap-2.5 px-3 py-2.5">
            <span className="border-accent/25 border-t-accent size-3.5 flex-none animate-spin rounded-full border-2" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">
                {clip.running.translated ? t("banner.runningTrans") : t("banner.running")}
              </div>
              <div className="truncate opacity-85">
                {t("banner.runningSub", { chars: clip.running.chars.toLocaleString(locale) })}
              </div>
            </div>
          </div>
        )}

        {/* 已归档 / 刚完成提示条 */}
        {online && !clip.running && topArchive && (
          <div className="bg-ok-soft text-ok rounded-tau-md text-tau-sm flex items-center gap-2.5 px-3 py-2.5">
            <Check size={15} strokeWidth={2.2} className="flex-none" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">
                {t("banner.archived", { where: whereText(topArchive) })}
              </div>
              <div className="truncate opacity-85">
                {clip.lastArchive ? t("banner.doneSub") : t("banner.archivedSub")}
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleOpenArchive(topArchive)}
              className="inline-flex flex-none items-center gap-0.5 font-medium hover:underline"
            >
              {t("banner.open")}
              <ArrowUpRight size={12} strokeWidth={2} />
            </button>
          </div>
        )}

        {/* 离线提示条 */}
        {!online && (
          <div className="bg-warn-soft text-warn rounded-tau-md text-tau-sm flex items-center gap-2.5 px-3 py-2.5">
            <Plug size={15} strokeWidth={1.8} className="flex-none" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{t("banner.offlineTitle")}</div>
              <div className="opacity-90">{t("banner.offlineSub")}</div>
            </div>
            <button
              type="button"
              onClick={() => controller.openTau()}
              className="bg-surface text-ink-1 rounded-tau-sm flex-none px-2 py-1 font-medium"
            >
              {t("banner.openTau")}
            </button>
          </div>
        )}

        {/* 旧版 Tau 降级提示 */}
        {unsupported && (
          <div className="border-line-1 bg-page rounded-tau-md text-tau-sm space-y-1 border px-3 py-2.5">
            <div className="text-ink-1 font-medium">{t("banner.unsupportedTitle")}</div>
            <div className="text-ink-2">{t("banner.unsupportedSub")}</div>
          </div>
        )}

        {clip.error && !unsupported && (
          <p role="alert" className="text-tau-meta text-danger">
            {clip.error}
          </p>
        )}

        {/* 1. 保存位置（四选一） */}
        <div>
          <div className="text-tau-sm text-ink-3 mb-1.5 flex items-center justify-between gap-2">
            <span className="flex-none">{t("saveTo")}</span>
            <span className="truncate">{t(`hint.${target}`)}</span>
          </div>
          <div className="bg-surface-hover rounded-tau-md grid grid-cols-4 gap-1 p-1">
            {TARGETS.map(({ key, icon: Icon }) => {
              const active = target === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTarget(key)}
                  className={cn(
                    "rounded-tau-sm inline-flex h-8 items-center justify-center gap-1 text-tau-sm font-medium transition-colors",
                    active ? "bg-surface text-ink-1 shadow-card" : "text-ink-2 hover:text-ink-1"
                  )}
                >
                  <Icon size={13} strokeWidth={1.8} />
                  {t(`target.${key}`)}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. 标题与正文范围 */}
        <div>
          <input
            type="text"
            value={title}
            placeholder={t("titlePlaceholder")}
            aria-label={t("titlePlaceholder")}
            onChange={event => setTitle(event.target.value)}
            className="bg-surface text-ink-1 focus:border-accent rounded-tau-sm -mx-2 block w-[calc(100%+16px)] border border-transparent px-2 py-1 font-serif text-[16px] leading-snug font-bold outline-none focus:shadow-[var(--tau-focus-ring)]"
          />
          <div className="text-tau-sm text-ink-3 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="truncate">{location.hostname}</span>
            {clip.author && (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{clip.author}</span>
              </>
            )}
            <span aria-hidden>·</span>
            <span className="tabular-nums">
              {clip.imageCount > 0
                ? t("stats.wordsImages", {
                    words: clip.wordCount.toLocaleString(locale),
                    images: clip.imageCount.toLocaleString(locale),
                  })
                : t("stats.words", { words: clip.wordCount.toLocaleString(locale) })}
            </span>
            <button
              type="button"
              onClick={() =>
                clip.picking ? controller.clip.cancelPicking() : controller.clip.startPicking()
              }
              className="text-accent-text ml-auto inline-flex items-center gap-1 font-medium hover:underline"
            >
              <MousePointerClick size={12} strokeWidth={1.9} />
              {clip.picking ? t("pick.exit") : t("pick.start")}
            </button>
          </div>
          {clip.regionLabel && (
            <div className="bg-accent-soft text-accent-text rounded-tau-sm text-tau-sm mt-1.5 flex items-center justify-between gap-2 px-2.5 py-1">
              <span className="truncate">{t("pick.region", { label: clip.regionLabel })}</span>
              <button
                type="button"
                onClick={() => controller.clip.resetRegion()}
                className="flex-none hover:underline"
              >
                {t("pick.reset")}
              </button>
            </div>
          )}
        </div>

        {/* 3a. 项目与放入位置（@tau/ui Select） */}
        {target === "project" && online && (
          <div className="space-y-2">
            <div className="text-tau-sm text-ink-3 flex items-center justify-between">
              <span>{t("project.select")}</span>
              <span>{t("project.sortHint")}</span>
            </div>
            {!targets?.projects.length ? (
              <p className="text-tau-meta text-ink-3 border-line-1 rounded-tau-md border border-dashed p-3 text-center">
                {t("project.empty")}
              </p>
            ) : (
              <>
                <div className="max-h-[124px] space-y-1 overflow-y-auto">
                  {targets.projects.map(item => {
                    const active = selectedProject?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setProjectId(item.id)}
                        className={cn(
                          "rounded-tau-md flex w-full items-center gap-2.5 border px-2.5 py-2 text-left transition-colors",
                          active
                            ? "border-accent bg-selected"
                            : "border-line-1 bg-surface hover:bg-hover"
                        )}
                      >
                        <span
                          className={cn(
                            "grid size-3.5 flex-none place-items-center rounded-full border",
                            active ? "border-accent" : "border-ink-3"
                          )}
                        >
                          {active && <span className="bg-accent size-1.5 rounded-full" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-tau-body text-ink-1 truncate font-medium">
                            {item.title}
                          </div>
                          <div className="text-tau-micro text-ink-3 truncate">
                            {t("project.meta", {
                              items: item.itemCount.toLocaleString(locale),
                              webs: item.webCount.toLocaleString(locale),
                            })}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {selectedProject && (
                  <div className="text-tau-sm flex items-center gap-2">
                    <span className="text-ink-3 flex-none">{t("project.parent")}</span>
                    <Select
                      size="sm"
                      aria-label={t("project.parent")}
                      className="min-w-0 flex-1"
                      options={parentOptions}
                      value={currentParentValue}
                      onValueChange={val =>
                        setParentByProject(prev => ({ ...prev, [selectedProject.id]: val }))
                      }
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* 3b. 文章 / 卡片标签 */}
        {(target === "article" || target === "card") && (
          <div className="space-y-1.5">
            <div className="text-tau-sm text-ink-3">{t(`tags.${target}`)}</div>
            <div className="border-line-1 bg-surface rounded-tau-md flex flex-wrap items-center gap-1.5 border px-2.5 py-1.5">
              {tags.map(tag => (
                <span
                  key={tag}
                  className="bg-accent-soft text-accent-text text-tau-sm inline-flex h-5 items-center gap-1 rounded-full px-2"
                >
                  <span>{tag}</span>
                  <button
                    type="button"
                    aria-label={tag}
                    onClick={() => setTags(prev => prev.filter(item => item !== tag))}
                    className="leading-none opacity-70 hover:opacity-100"
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                type="text"
                value={tagDraft}
                placeholder={t("tags.placeholder")}
                onChange={event => setTagDraft(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    addTag(tagDraft);
                    setTagDraft("");
                  }
                }}
                className="text-ink-1 placeholder:text-ink-3 text-tau-sm min-w-[100px] flex-1 bg-transparent outline-none"
              />
            </div>
            {recentTagSuggestions.length > 0 && (
              <div className="text-tau-sm flex flex-wrap items-center gap-1.5">
                <span className="text-ink-3">{t("tags.recent")}</span>
                {recentTagSuggestions.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => addTag(tag)}
                    className="bg-hover text-ink-2 hover:text-ink-1 rounded-full px-2 py-0.5 transition-colors"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 3c. Notebook 选择 */}
        {target === "notebook" && online && (
          <div className="space-y-1.5">
            <div className="text-tau-sm text-ink-3 flex items-center justify-between">
              <span>{t("notebook.select")}</span>
              <span>{t("notebook.indexHint")}</span>
            </div>
            {!targets?.notebooks.length ? (
              <p className="text-tau-meta text-ink-3 border-line-1 rounded-tau-md border border-dashed p-3 text-center">
                {t("notebook.empty")}
              </p>
            ) : (
              <div className="max-h-[140px] space-y-1 overflow-y-auto">
                {targets.notebooks.map(item => {
                  const active = (notebookId ?? targets.notebooks[0]?.id) === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setNotebookId(item.id)}
                      className={cn(
                        "rounded-tau-md flex w-full items-center gap-2.5 border px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-accent bg-selected"
                          : "border-line-1 bg-surface hover:bg-hover"
                      )}
                    >
                      <span
                        className={cn(
                          "grid size-3.5 flex-none place-items-center rounded-full border",
                          active ? "border-accent" : "border-ink-3"
                        )}
                      >
                        {active && <span className="bg-accent size-1.5 rounded-full" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-tau-body text-ink-1 truncate font-medium">
                          {item.title}
                        </div>
                        <div className="text-tau-micro text-ink-3 truncate">
                          {t("notebook.meta", {
                            count: item.resourceCount.toLocaleString(locale),
                          })}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 4. 剪藏引擎与选项 */}
        <div className="border-line-2 space-y-2.5 border-t pt-2.5">
          <div className="text-tau-sm flex items-center justify-between">
            <span className="text-ink-3">{t("engine.title")}</span>
            <span className="text-tau-micro text-ink-3 truncate">
              {!hasLlmModel && online
                ? t("engine.modelMissing")
                : effectiveEngine === "llm"
                  ? targets?.llmModelLabel
                    ? t("engine.modelLlm", { model: targets.llmModelLabel })
                    : t("engine.modelDefault")
                  : t("engine.modelSmart")}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={online && !hasLlmModel}
              onClick={() => setEngine("llm")}
              className={cn(
                "rounded-tau-md border px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                effectiveEngine === "llm"
                  ? "border-accent bg-selected text-accent-text"
                  : "border-line-1 bg-surface text-ink-1 hover:bg-hover"
              )}
            >
              <div className="text-tau-sm flex items-center gap-1.5 font-medium">
                <Sparkles size={13} strokeWidth={1.9} />
                {t("engine.llm")}
              </div>
              <div className="text-tau-micro text-ink-3 mt-0.5 leading-snug">
                {t("engine.llmSub")}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setEngine("smart")}
              className={cn(
                "rounded-tau-md border px-2.5 py-2 text-left transition-colors",
                effectiveEngine === "smart"
                  ? "border-accent bg-selected text-accent-text"
                  : "border-line-1 bg-surface text-ink-1 hover:bg-hover"
              )}
            >
              <div className="text-tau-sm flex items-center gap-1.5 font-medium">
                <Zap size={13} strokeWidth={1.9} />
                {t("engine.smart")}
              </div>
              <div className="text-tau-micro text-ink-3 mt-0.5 leading-snug">
                {t("engine.smartSub")}
              </div>
            </button>
          </div>

          <div className="space-y-2 pt-0.5">
            {effectiveEngine === "llm" && hasLlmModel && (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-tau-sm text-ink-1 font-medium">{t("opt.translate")}</div>
                  <div className="text-tau-micro text-ink-3">{t("opt.translateDesc")}</div>
                </div>
                <Switch
                  aria-label={t("opt.translate")}
                  checked={translateToChinese}
                  onCheckedChange={setTranslateToChinese}
                />
              </div>
            )}

            {showSyncRow && (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-tau-sm text-ink-1 font-medium">
                    {target === "project"
                      ? t("opt.syncProject")
                      : t("opt.syncOther", { count: annotations.length })}
                  </div>
                  <div className="text-tau-micro text-ink-3">
                    {target === "project" ? t("opt.syncProjectDesc") : t("opt.syncOtherDesc")}
                  </div>
                </div>
                <Switch
                  aria-label={
                    target === "project"
                      ? t("opt.syncProject")
                      : t("opt.syncOther", { count: annotations.length })
                  }
                  checked={syncNotes}
                  onCheckedChange={setSyncNotes}
                />
              </div>
            )}

            {clip.imageCount > 0 && (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-tau-sm text-ink-1 font-medium">{t("opt.images")}</div>
                  <div className="text-tau-micro text-ink-3">{t("opt.imagesDesc")}</div>
                </div>
                <Switch
                  aria-label={t("opt.images")}
                  checked={downloadImages}
                  onCheckedChange={setDownloadImages}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 底部操作栏（每屏至多一枚 primary 实心按钮） */}
      <footer className="border-line-2 bg-surface flex items-center gap-2 border-t px-4 py-3">
        <button
          type="button"
          onClick={() => void controller.clip.copyMarkdown(t("copiedMd"))}
          className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm text-tau-sm inline-flex h-8 items-center gap-1.5 px-2 transition-colors"
        >
          <Copy size={13.5} strokeWidth={1.8} />
          {t("copyMd")}
        </button>
        <span className="flex-1" />
        {online && existingForTarget && !clip.lastArchive && !busy && (
          <Button size="sm" variant="secondary" onClick={() => void handleSubmit(true)}>
            {t("saveNew")}
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          disabled={!canSubmit}
          onClick={() => void handleSubmit(false)}
        >
          {primaryLabel}
        </Button>
      </footer>
    </>
  );
}
