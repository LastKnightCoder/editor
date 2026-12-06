import {
  notebookTranslator,
  useNotebookI18n,
  notebookError,
  NotebookUiError,
} from "@/features/vibe-learning/i18n";
import { configureLlmAction } from "@/services/prerequisites";
/**
 * 生成配置弹窗（内置生成应用、插件的 Notebook 输出与 PPT / 报告的 AI 编辑共用一张）：
 * 选资料、写要求，按类型多出风格 / 模板，插件输出在中间放插件自己的选项区；「开始」后建好产物占位即关闭，
 * 生成在后台进行，过程在阅读区看。
 */

import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { Button, Dialog, DialogBody, Input, Textarea, toast } from "@tau/ui";
import type { JsonValue } from "@tau/plugins";

import { getVLResourcesByProjectId } from "@/commands/vibe-learning";
import { PPT_TEMPLATES, DEFAULT_TEMPLATE_ID } from "@/constants/ppt-templates";
import { REPORT_TEMPLATES, DEFAULT_REPORT_TEMPLATE_ID } from "@/constants/report-templates";
import type { VideoEbookRewriteStyle } from "@/constants/prompts/video-ebook-rewrite";
import type { VLNote, VLResource } from "@/types/vibe-learning";
import {
  PluginNotebookSlot,
  notebookOutputIcon,
  useGrantNotebook,
  type RegisteredPluginNotebookOutput,
} from "@/app/plugins/notebook-outputs";

import { GENERATE_APPS, NOTE_ICONS } from "../appMeta";
import { getNotebookOutput, TASK_DIALOG_COPY } from "../../../outputs/registry";
import { startVLTask } from "../tasks/runner";
import type { VLTaskKind } from "../tasks/store";
import { Field, OptionCards, ResourceChecklist, TemplatePicker } from "./fields";
import { ARTICLE_STYLES } from "./styles";
const t = notebookTranslator.t;

const COPY = TASK_DIALOG_COPY;

export interface GenerateDialogProps {
  kind: VLTaskKind;
  projectId: number;
  mainDbName: string;
  /** AI 编辑的目标 */
  note?: VLNote;
  /** kind 为 plugin 时：插件的 Notebook 输出 */
  output?: RegisteredPluginNotebookOutput;
  notebookTitle: string;
  /** 已加载的项目资料（传入时直接复用，不重复请求） */
  resources?: VLResource[];
  /** 显式预选的资料 ID 列表（如单份资料入口或左栏范围） */
  initialSelectedIds?: number[];
  onClose: () => void;
  /** 任务已启动（产物占位已建好） */
  onStarted: (result: {
    taskId: string;
    note?: VLNote;
    quizSetId?: number;
    pluginEntityId?: number;
  }) => void;
}

function resolveInitialIds(
  readyResources: VLResource[],
  initialSelectedIds: number[] | undefined,
  defaultSelectAll: boolean
): number[] {
  if (initialSelectedIds && initialSelectedIds.length > 0) {
    const allowed = new Set(initialSelectedIds);
    const scoped = readyResources.filter(r => allowed.has(r.id)).map(r => r.id);
    if (scoped.length > 0) return scoped;
  }
  return defaultSelectAll ? readyResources.map(r => r.id) : [];
}

function useDialogResourceSelection(params: {
  projectId: number;
  providedResources?: VLResource[];
  initialSelectedIds?: number[];
  defaultSelectAll: boolean;
}) {
  const { projectId, providedResources, initialSelectedIds, defaultSelectAll } = params;
  const readyProvided = useMemo(
    () => (providedResources ? providedResources.filter(r => r.markdownPath) : null),
    [providedResources]
  );
  const [fetchedResources, setFetchedResources] = useState<VLResource[]>([]);
  const [loading, setLoading] = useState(readyProvided === null);
  const [selectedResourceIds, setSelectedResourceIds] = useState<number[]>(() =>
    readyProvided ? resolveInitialIds(readyProvided, initialSelectedIds, defaultSelectAll) : []
  );

  useEffect(() => {
    if (readyProvided !== null) return;
    if (!projectId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void getVLResourcesByProjectId(projectId)
      .then(data => {
        if (cancelled) return;
        const ready = data.filter(r => r.markdownPath);
        setFetchedResources(ready);
        setSelectedResourceIds(resolveInitialIds(ready, initialSelectedIds, defaultSelectAll));
      })
      .catch(error => {
        if (cancelled) return;
        console.error("Failed to load resources:", error);
        toast.error(t("resource.loadFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, readyProvided, initialSelectedIds, defaultSelectAll]);

  const resources = readyProvided ?? fetchedResources;
  const isAllSelected = useMemo(
    () => resources.length > 0 && selectedResourceIds.length === resources.length,
    [resources.length, selectedResourceIds.length]
  );
  const toggleResource = useMemoizedFn((resourceId: number) => {
    setSelectedResourceIds(prev =>
      prev.includes(resourceId) ? prev.filter(id => id !== resourceId) : [...prev, resourceId]
    );
  });
  const toggleAll = useMemoizedFn(() => {
    setSelectedResourceIds(isAllSelected ? [] : resources.map(r => r.id));
  });
  const getSelectedResources = useMemoizedFn(() =>
    resources.filter(r => selectedResourceIds.includes(r.id))
  );

  return {
    resources,
    selectedResourceIds,
    loading,
    isAllSelected,
    toggleResource,
    toggleAll,
    getSelectedResources,
  };
}

export function GenerateDialog({
  kind,
  projectId,
  mainDbName,
  note,
  output,
  notebookTitle,
  resources: providedResources,
  initialSelectedIds,
  onClose,
  onStarted,
}: GenerateDialogProps) {
  useNotebookI18n();
  const isEdit = kind === "ppt_edit" || kind === "report_edit";
  const [open, setOpen] = useState(true);
  const [starting, setStarting] = useState(false);
  const [userPrompt, setUserPrompt] = useState("");
  const [style, setStyle] = useState<VideoEbookRewriteStyle>("magazine");
  const [templateId, setTemplateId] = useState(
    kind === "report" ? DEFAULT_REPORT_TEMPLATE_ID : DEFAULT_TEMPLATE_ID
  );
  const [quizName, setQuizName] = useState("");
  const [pluginOptions, setPluginOptions] = useState<JsonValue | undefined>(undefined);
  const [pluginBlocker, setPluginBlocker] = useState<string | null>(null);
  const grantNotebook = useGrantNotebook();
  const PluginOptions = output?.definition.options;

  // AI 编辑默认不带参考资料；生成默认继承左栏范围或单份入口，无指定时全选
  const selection = useDialogResourceSelection({
    projectId,
    providedResources,
    initialSelectedIds: isEdit ? undefined : initialSelectedIds,
    defaultSelectAll: !isEdit,
  });

  const app = GENERATE_APPS.find(a => a.key === kind);
  const Icon = isEdit
    ? NOTE_ICONS[kind === "ppt_edit" ? "ppt" : "report"]
    : output
      ? notebookOutputIcon(output)
      : (app?.icon ?? Sparkles);
  const title = isEdit
    ? t("kind.aiEdit")
    : t("generate.title", { kind: output?.definition.title ?? app?.label ?? "" });
  const subtitle = output ? (output.definition.description ?? "") : COPY[kind].subtitle;

  const blocker =
    !isEdit && selection.selectedResourceIds.length === 0
      ? t("generate.selectResource")
      : isEdit && !userPrompt.trim()
        ? t("generate.writeChange")
        : output && pluginBlocker
          ? pluginBlocker
          : null;

  const close = () => setOpen(false);

  const handleStart = useMemoizedFn(async () => {
    if (blocker) {
      toast.warning(blocker);
      return;
    }
    setStarting(true);
    try {
      const picked = selection.getSelectedResources();
      const result = await startVLTask({
        kind,
        projectId,
        mainDbName,
        resourceIds: picked.map(r => r.id),
        resourceNames: picked.map(r => r.name),
        userPrompt: userPrompt.trim() || undefined,
        style,
        templateId,
        quizName:
          quizName.trim() ||
          (picked.length === 1 ? `${picked[0].name.replace(/\.[^.]+$/, "")} 测验` : undefined),
        plugin: output
          ? {
              output,
              options: pluginOptions,
              notebookTitle,
              grantNotebook: () => grantNotebook(output.context.pluginId, projectId),
            }
          : undefined,
        note,
      });
      onStarted(result);
      close();
    } catch (error) {
      const modelMissing =
        error instanceof NotebookUiError && error.messageKey === "task.modelMissing";
      toast.error(
        notebookError(error, "generate.startFailed"),
        modelMissing ? { action: configureLlmAction("chat") } : undefined
      );
      setStarting(false);
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && close()}
      onAfterClose={onClose}
      title={title}
      icon={<Icon className="size-4" strokeWidth={1.75} />}
      subtitle={subtitle || undefined}
      context={isEdit ? note?.title : undefined}
      width={getNotebookOutput(kind)?.dialog.width ?? (output ? 640 : 560)}
      locked={starting}
      impact={blocker ?? t("generate.background")}
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={starting} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={Sparkles}
            loading={starting}
            disabled={!!blocker}
            onClick={handleStart}
          >
            {isEdit ? t("generate.rewrite") : t("generate.start")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-4">
          {kind === "quiz" && (
            <Field label={t("quiz.name")} hint={t("generate.quizNameHint")}>
              <Input
                value={quizName}
                onChange={e => setQuizName(e.target.value)}
                placeholder={t("generate.quizNamePlaceholder")}
              />
            </Field>
          )}

          {isEdit && (
            <Field label={t("generate.changes")}>
              <Textarea
                data-autofocus
                value={userPrompt}
                onChange={e => setUserPrompt(e.target.value)}
                placeholder={COPY[kind].placeholder}
                rows={4}
              />
            </Field>
          )}

          <ResourceChecklist
            resources={selection.resources}
            selectedIds={selection.selectedResourceIds}
            loading={selection.loading}
            allSelected={selection.isAllSelected}
            onToggle={selection.toggleResource}
            onToggleAll={selection.toggleAll}
            optional={isEdit}
          />

          {kind === "article" && (
            <OptionCards
              label={t("generate.articleStyle")}
              options={ARTICLE_STYLES}
              value={style}
              onChange={setStyle}
            />
          )}
          {kind === "ppt" && (
            <TemplatePicker
              kind="ppt"
              label={t("generate.style")}
              templates={PPT_TEMPLATES}
              value={templateId}
              onChange={setTemplateId}
              partition="persist:ppt-template-preview"
            />
          )}
          {kind === "report" && (
            <TemplatePicker
              kind="report"
              label={t("generate.reportStyle")}
              templates={REPORT_TEMPLATES}
              value={templateId}
              onChange={setTemplateId}
              partition="persist:report-template-preview"
            />
          )}

          {output && PluginOptions && (
            <PluginNotebookSlot output={output} resetKeys={[output.id]}>
              <PluginOptions
                context={output.context}
                target={{
                  notebook: { id: String(projectId), title: notebookTitle },
                  resources: selection
                    .getSelectedResources()
                    .map(r => ({ id: String(r.id), name: r.name })),
                }}
                value={pluginOptions}
                onChange={setPluginOptions}
                setBlocker={setPluginBlocker}
              />
            </PluginNotebookSlot>
          )}

          {!isEdit && (
            <Field label={t("generate.requirements")} hint={t("generate.optional")}>
              <Textarea
                value={userPrompt}
                onChange={e => setUserPrompt(e.target.value)}
                placeholder={COPY[kind].placeholder}
                rows={3}
              />
            </Field>
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
}
