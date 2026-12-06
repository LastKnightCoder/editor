import { NotebookUiError } from "../../../i18n";
/**
 * Vibe Learning 生成任务执行器（模块级，不随组件卸载）：
 * 建产物占位 → 带本项目的资料检索工具跑模型 → 逐轮记录推理 / 工具 / 正文 → 按类型落库。
 * 离开页面任务照跑；状态写进 useVLTaskStore 供目录与执行过程页订阅。
 */

import { PPTWorkspace } from "@/services/ppt/workspace";
import { decodePPTFiles, type PPTFiles } from "@/services/ppt/document";
import type { Descendant } from "slate";
import { createContent, getContentById, replaceContent } from "@/commands";
import { createVLNote, updateVLNote, getVLResourcesByProjectId } from "@/commands/vibe-learning";
import { createVLQuizSet, createVLQuizItemsBatch } from "@/commands/vl-quiz";
import { bindDatabaseCommands } from "@/services/command-context";
import { runGenerationTask, type GenerationRequest } from "@/services/generation-orchestrator";
import useSettingStore from "@/stores/useSettingStore";
import { invalidateQuizzes } from "../../../quizQueries";
import { queryClient } from "@/queryClient";
import { createUnifiedVibeLearningTool } from "@/tools/vibeLearningSearchTool";
import { migratePPT, originalPPTSource } from "@/services/ppt/migrate";
import { readManifest } from "@/services/ppt/document";
import { cleanReportHtmlContent } from "@/constants/prompts/report-generation";
import { getTemplateById, getDefaultTemplate } from "@/constants/ppt-templates";
import { getReportTemplateById, getDefaultReportTemplate } from "@/constants/report-templates";
import type { VideoEbookRewriteStyle } from "@/constants/prompts/video-ebook-rewrite";
import type { LLMModelSetting, LLMProviderSetting, PiThinkingLevel } from "@/types/pi-llm";
import type { VLNote, VLNoteType } from "@/types/vibe-learning";
import { getContentLength, getMarkdown } from "@/utils";
import { parsePartialQuizPrompts, parseQuizResponse } from "./quizParse";
import {
  sanitizeVLCitationsInMarkdown,
  stripVLCitationDirectives,
  type VLCitationTarget,
} from "@/utils/vlCitation";
import { sanitizeVLCitationsInHtml, collectReportCitations } from "@/utils/reportCitations";
import { addPluginLink } from "@/commands/plugin-links";
import { locatePluginEntity } from "@/commands/plugin-entities";
import type { JsonValue, PluginNotebookOutputPlan } from "@tau/plugins";
import type { RegisteredPluginNotebookOutput } from "@/app/plugins/runtime";
import { useSettingsStore } from "@/app/settingsStore";
import { openPage } from "@/services/page-navigation";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import { dismissAiNotice, isViewingPage, notifyAiTask } from "@/services/notifications/aiNotify";
import {
  useVLTaskStore,
  type VLOpenTarget,
  type VLTask,
  type VLTaskKind,
  type VLTaskTurn,
} from "./store";

export interface VLTaskInput {
  /** 只约束任务交接前的准备；已启动任务由 cancelVLTask 管理。 */
  startSignal?: AbortSignal;
  kind: VLTaskKind;
  projectId: number;
  mainDbName: string;
  resourceIds: number[];
  resourceNames: string[];
  userPrompt?: string;
  /** 文章风格 */
  style?: VideoEbookRewriteStyle;
  /** PPT / 报告模板 */
  templateId?: string;
  /** 测验集名称 */
  quizName?: string;
  /** 笔记类产物的标题（缺省用类型名；PPT / 报告落库时改用 HTML 里的标题） */
  title?: string;
  /** 插件的 Notebook 输出：注册项、选项区的值与 Notebook 标题 */
  plugin?: {
    output: RegisteredPluginNotebookOutput;
    options: JsonValue | undefined;
    notebookTitle: string;
    grantNotebook: () => Promise<unknown> | undefined;
  };
  /** AI 编辑的目标笔记 */
  note?: VLNote;
}

/** 笔记类产物的类型与占位标题 */
const NOTE_KIND: Partial<Record<VLTaskKind, { type: VLNoteType; title: string }>> = {
  outline: { type: "outline", title: "学习大纲" },
  highlights: { type: "highlights", title: "重点提炼" },
  article: { type: "article", title: "学习文章" },
  mindmap: { type: "mindmap", title: "思维导图" },
  ppt: { type: "ppt", title: "演示文稿" },
  report: { type: "report", title: "报告" },
};

/** 正文可以边生成边落库的类型（中途关应用也留得住已写的部分） */
const LIVE_SAVE: VLTaskKind[] = ["outline", "highlights", "article"];
/** 停止 / 失败时半截输出仍然可用的类型（HTML、JSON、插件产物的半截不可用） */
const KEEP_PARTIAL: VLTaskKind[] = [...LIVE_SAVE, "mindmap"];

const EMPTY_CONTENT: Descendant[] = [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] },
] as unknown as Descendant[];

interface Runtime {
  input: VLTaskInput;
  /** 插件产物：prepare 返回的任务说明，重新生成时沿用 */
  plan?: PluginNotebookOutputPlan;
  /** 停止时中止：生成与插件产物的后续处理共用 */
  abort: AbortController;
  contentId?: number;
  reportCitations?: VLCitationTarget[];
  ppt?: { workspace: PPTWorkspace; revision: string; original: Descendant[] };
  controller?: AbortController;
  cancelled: boolean;
}
const runtimes = new Map<string, Runtime>();
/** 仅保留最近有限数量的已结束运行时以支持重跑，避免长会话无限累积内存 */
const MAX_RETAINED_FINISHED_RUNTIMES = 24;

async function closeRuntimeWorkspace(runtime: Runtime): Promise<void> {
  const ppt = runtime.ppt;
  if (!ppt) return;
  runtime.ppt = undefined;
  try {
    await ppt.workspace.close();
  } catch (error) {
    console.error("[vl-task] 关闭 PPT 临时工作区失败", error);
  }
}

function evictOldFinishedRuntimes(keepTaskId: string): void {
  const tasks = useVLTaskStore.getState().tasks;
  const finishedIds: string[] = [];
  for (const [id] of runtimes) {
    if (id === keepTaskId) continue;
    const status = tasks[id]?.status;
    if (!status || status !== "running") {
      finishedIds.push(id);
    }
  }
  const overflow = finishedIds.length - MAX_RETAINED_FINISHED_RUNTIMES;
  if (overflow <= 0) return;
  for (const id of finishedIds.slice(0, overflow)) {
    const stale = runtimes.get(id);
    runtimes.delete(id);
    if (stale) void closeRuntimeWorkspace(stale);
  }
}

const commandsFor = (databaseName: string, signal?: AbortSignal) =>
  bindDatabaseCommands(
    {
      createContent,
      getContentById,
      getVLResourcesByProjectId,
      replaceContent,
      createVLNote,
      updateVLNote,
      createVLQuizSet,
      createVLQuizItemsBatch,
    },
    { databaseName, signal }
  );

function llmConfig(): {
  provider: LLMProviderSetting;
  model: LLMModelSetting;
  thinkingLevel?: PiThinkingLevel;
} {
  const { llmProviders: llmConfigs, llmUsageSettings } = useSettingStore.getState().setting;
  const usage = llmUsageSettings.chat;
  const provider = usage ? llmConfigs.find(c => c.id === usage.providerId) : undefined;
  const model = usage ? provider?.models?.find(m => m.id === usage.modelId) : undefined;
  if (!provider || !model)
    throw new NotebookUiError("task.modelMissing", "请先在设置中配置 AI 模型");
  return { provider, model, thinkingLevel: usage?.thinkingLevel };
}

const htmlTitle = (html: string) => html.match(/<title>(.*?)<\/title>/i)?.[1]?.trim();
const htmlNoteMarkdown = (html: string) => `\`\`\`html\n${html}\n\`\`\``;

/** 节流写 store：流式回调很密，80ms 合并一次 */
function createWriter(id: string) {
  let pending: ((t: VLTask) => Partial<VLTask>)[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const batch = pending;
    pending = [];
    if (batch.length === 0) return;
    useVLTaskStore.getState().patch(id, task => {
      let draft = { ...task };
      for (const fn of batch) draft = { ...draft, ...fn(draft) };
      return draft;
    });
  };
  return {
    queue(fn: (t: VLTask) => Partial<VLTask>) {
      pending.push(fn);
      if (!timer) timer = setTimeout(flush, 80);
    },
    flush() {
      if (timer) clearTimeout(timer);
      flush();
    },
  };
}

function upsertTurn(
  turns: VLTaskTurn[],
  turnId: string | undefined,
  fn: (t: VLTaskTurn) => VLTaskTurn
) {
  const id = turnId ?? turns[turns.length - 1]?.id ?? "t0";
  const index = turns.findIndex(t => t.id === id);
  const base: VLTaskTurn = index >= 0 ? turns[index] : { id, reasoning: "", tools: [], text: "" };
  const next = [...turns];
  if (index >= 0) next[index] = fn(base);
  else next.push(fn(base));
  return next;
}

function buildRequest(
  input: VLTaskInput,
  currentHtml: string | undefined,
  runtime: Runtime
): GenerationRequest {
  const sourcePayload = {
    projectId: input.projectId,
    mainDbName: input.mainDbName,
    resourceNames: input.resourceNames,
    userPrompt: input.userPrompt || undefined,
  };
  const base = { sourceType: "vibe_learning" as const, sourcePayload };
  switch (input.kind) {
    case "article":
      return { ...base, taskType: "article", taskPayload: { style: input.style ?? "magazine" } };
    case "ppt":
    case "ppt_edit":
      if (!runtime.ppt)
        throw new NotebookUiError("task.workspaceMissing", "演示文稿工作目录未就绪");
      return {
        ...base,
        taskType: input.kind,
        taskPayload: { template: runtime.ppt.workspace.template },
      };
    case "report":
      return {
        ...base,
        taskType: "report",
        taskPayload: {
          template:
            (input.templateId && getReportTemplateById(input.templateId)) ||
            getDefaultReportTemplate(),
        },
      };
    case "report_edit":
      return { ...base, taskType: input.kind, taskPayload: { currentHtml: currentHtml ?? "" } };
    case "plugin": {
      const plan = runtime.plan;
      if (!plan || !input.plugin)
        throw new NotebookUiError("task.pluginPlanMissing", "插件产物缺少任务说明");
      return {
        ...base,
        taskType: "plugin",
        taskPayload: {
          pluginId: input.plugin.output.context.pluginId,
          title: plan.title,
          instructions: plan.instructions,
          ...(plan.reminders ? { reminders: plan.reminders } : {}),
        },
      };
    }
    default:
      return { ...base, taskType: input.kind, taskPayload: {} } as GenerationRequest;
  }
}

/** AI 编辑：读出笔记当前的 HTML */
async function loadReportHtml(note: VLNote, databaseName: string, signal?: AbortSignal) {
  const content = await commandsFor(databaseName, signal).getContentById(note.contentId);
  const markdown = content ? getMarkdown(content.content) : "";
  const html = cleanReportHtmlContent(markdown);
  if (!html.trim()) throw new NotebookUiError("task.currentUnavailable", "无法读取当前内容");
  return html;
}

/**
 * 启动任务：同步建好产物占位（失败直接抛给调用方，弹窗留着），随后在后台执行。
 * 返回新建 / 目标笔记，调用方据此在阅读区打开执行过程。
 */
export async function startVLTask(
  input: VLTaskInput,
  reuse?: {
    taskId: string;
    noteId?: number;
    quizSetId?: number;
    contentId?: number;
    plan?: PluginNotebookOutputPlan;
  }
): Promise<{ taskId: string; note?: VLNote; quizSetId?: number; pluginEntityId?: number }> {
  const { startSignal, ...taskInput } = input;
  input = taskInput;
  startSignal?.throwIfAborted();
  const commands = commandsFor(input.mainDbName, startSignal);
  const config = llmConfig();
  const store = useVLTaskStore.getState();
  const taskId = reuse?.taskId ?? `vl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  let note: VLNote | undefined = input.note;
  let quizSetId = reuse?.quizSetId;
  let contentId = reuse?.contentId ?? input.note?.contentId;
  let title = input.note?.title ?? "";
  let currentHtml: string | undefined;
  let plan = reuse?.plan;
  let pluginTask: VLTask["plugin"];

  if (input.kind === "plugin") {
    const plugin = input.plugin;
    if (!plugin) throw new NotebookUiError("task.pluginMissing", "缺少插件输出");
    const { output } = plugin;
    const pluginId = output.context.pluginId;
    if (!plan) {
      plan = await output.definition.prepare({
        notebook: { id: String(input.projectId), title: plugin.notebookTitle },
        resources: input.resourceIds.map((id, i) => ({
          id: String(id),
          name: input.resourceNames[i],
        })),
        userPrompt: input.userPrompt ?? "",
        options: plugin.options,
        signal: startSignal ?? new AbortController().signal,
      });
      try {
        // 产物须是这个插件声明的那类实体，再挂到 Notebook 上
        const entity = await locatePluginEntity(input.mainDbName, Number(plan.entity));
        if (!entity || entity.pluginId !== pluginId || entity.kind !== output.definition.kind)
          throw new NotebookUiError("task.invalidOutput", "插件返回的产物无效");
        await plugin.grantNotebook();
        await addPluginLink(
          input.mainDbName,
          pluginId,
          {
            id: crypto.randomUUID(),
            from: entity.id,
            to: { kind: "notebook", id: String(input.projectId) },
            role: "output",
            data: {},
          },
          true
        );
      } catch (error) {
        await output.definition.fail?.({
          entity: plan.entity,
          reason: "failed",
          message: (error as Error).message || "建立产物失败",
        });
        throw error;
      }
    }
    title = plan.title;
    pluginTask = {
      pluginId,
      kind: output.definition.kind,
      entityId: Number(plan.entity),
      label: output.definition.title,
    };
  } else if (input.kind === "ppt_edit" || input.kind === "report_edit") {
    if (!input.note) throw new NotebookUiError("task.editMissing", "缺少要编辑的产物");
    if (input.kind === "report_edit")
      currentHtml = await loadReportHtml(input.note, input.mainDbName, startSignal);
  } else if (input.kind === "quiz") {
    title = input.quizName?.trim() || "测验";
    if (!quizSetId) {
      const quizSet = await commands.createVLQuizSet({
        projectId: input.projectId,
        name: title,
        emoji: "📝",
        resourceIds: input.resourceIds,
        prompt: input.userPrompt || undefined,
      });
      quizSetId = quizSet.id;
      void invalidateQuizzes(queryClient, input.mainDbName);
    }
  } else {
    const meta = NOTE_KIND[input.kind];
    if (!meta)
      throw new NotebookUiError("task.unsupported", `不支持的生成类型：${input.kind}`, {
        kind: input.kind,
      });
    title = input.title?.trim() || meta.title;
    if (!reuse?.noteId) {
      const newContentId = await commands.createContent(
        EMPTY_CONTENT,
        getContentLength(EMPTY_CONTENT)
      );
      if (!newContentId) throw new NotebookUiError("task.contentFailed", "创建内容失败");
      contentId = newContentId;
      note = await commands.createVLNote({
        projectId: input.projectId,
        contentId: newContentId,
        title,
        type: meta.type,
      });
    }
  }

  let ppt: Runtime["ppt"];
  if (input.kind === "ppt_edit" || input.kind === "ppt") {
    if (!contentId) throw new NotebookUiError("task.pptUnavailable", "无法读取演示文稿");
    const current = await commands.getContentById(contentId);
    if (!current?.revision) throw new NotebookUiError("task.pptRevision", "无法确认演示文稿修订");
    let files: PPTFiles = {};
    let source: string | undefined;
    let template =
      ((input.templateId && getTemplateById(input.templateId)) || getDefaultTemplate()).id + "-v1";
    if (input.kind === "ppt_edit") {
      const saved = decodePPTFiles(current.content);
      if (saved) files = saved;
      else {
        try {
          source = originalPPTSource(current.content);
          if (!source)
            throw new NotebookUiError("task.htmlUnavailable", "无法定位唯一的 HTML 正文");
          files = migratePPT(source, title);
        } catch (error) {
          throw new NotebookUiError(
            "task.splitFailed",
            "已保留旧稿，无法可靠拆页：" + (error as Error).message,
            { error: (error as Error).message }
          );
        }
      }
      template = readManifest(files["deck.json"]).template;
    }
    const previous = reuse && runtimes.get(taskId)?.ppt;
    const workspace =
      previous?.revision === current.revision
        ? previous.workspace
        : await PPTWorkspace.open(files, input.mainDbName, template);
    if (workspace !== previous?.workspace) {
      try {
        if (source) await workspace.checkOriginal(source);
        startSignal?.throwIfAborted();
      } catch (error) {
        await workspace.close();
        throw new NotebookUiError(
          "task.originalPreserved",
          "已保留原稿：" + (error as Error).message,
          { error: (error as Error).message }
        );
      }
      if (previous) await previous.workspace.close();
    }
    ppt = { workspace, revision: current.revision, original: current.content };
  }
  const reportCitations =
    currentHtml === undefined
      ? undefined
      : collectReportCitations(currentHtml, {
          databaseName: input.mainDbName,
          projectId: input.projectId,
          allowedResourceIds: (await commands.getVLResourcesByProjectId(input.projectId)).map(
            resource => resource.id
          ),
        });
  startSignal?.throwIfAborted();
  const noteId = reuse?.noteId ?? note?.id;
  startSignal?.throwIfAborted();
  store.put({
    id: taskId,
    databaseName: input.mainDbName,
    projectId: input.projectId,
    kind: input.kind,
    title,
    noteId,
    quizSetId,
    ...(pluginTask ? { plugin: pluginTask } : {}),
    pptProgress: ppt?.workspace.progress,
    status: "running",
    phase: "analyzing",
    phaseSource: "builtin",
    startedAt: Date.now(),
    turns: [],
    output: "",
    outputTokens: 0,
    resourceNames: input.resourceNames,
    userPrompt: input.userPrompt,
  });
  store.bumpProducts(input.projectId);

  const runtime: Runtime = {
    input,
    reportCitations,
    ppt,
    contentId,
    plan,
    abort: new AbortController(),
    cancelled: false,
  };
  runtimes.set(taskId, runtime);
  void executeInner(taskId, runtime, config, currentHtml);
  return { taskId, note, quizSetId, pluginEntityId: pluginTask?.entityId };
}

export function cancelVLTask(taskId: string) {
  const runtime = runtimes.get(taskId);
  if (!runtime) return;
  runtime.cancelled = true;
  runtime.controller?.abort();
  runtime.abort.abort(new DOMException("已停止", "AbortError"));
}

/** 失败 / 停止后按原配置重跑，写回同一个产物 */
export async function retryVLTask(taskId: string) {
  const task = useVLTaskStore.getState().tasks[taskId];
  const runtime = runtimes.get(taskId);
  if (!task || !runtime) throw new NotebookUiError("task.expired", "任务已失效，请重新发起");
  if (task.status === "running") throw new NotebookUiError("task.running", "任务仍在运行");
  let plan = runtime.plan;
  if (plan && !(await locatePluginEntity(runtime.input.mainDbName, Number(plan.entity))))
    plan = undefined;
  const result = await startVLTask(runtime.input, {
    taskId,
    noteId: task.noteId,
    quizSetId: task.quizSetId,
    contentId: runtime.contentId,
    plan,
  });
  if (result.pluginEntityId !== undefined && result.pluginEntityId !== task.plugin?.entityId)
    useVLTaskStore.getState().requestOpen(runtime.input.projectId, {
      kind: "plugin-output",
      id: result.pluginEntityId,
    });
}

async function executeInner(
  taskId: string,
  runtime: Runtime,
  config: { provider: LLMProviderSetting; model: LLMModelSetting; thinkingLevel?: PiThinkingLevel },
  currentHtml?: string
) {
  const { input } = runtime;
  const commands = commandsFor(input.mainDbName);
  const writer = createWriter(taskId);
  const store = useVLTaskStore.getState;
  const tool = createUnifiedVibeLearningTool(
    input.projectId,
    input.mainDbName,
    input.resourceIds.length > 0 ? { allowedResourceIds: input.resourceIds } : undefined
  );
  const taskTools = [tool, ...(runtime.ppt?.workspace.tools ?? [])];
  let liveSaved = "";
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  let liveWrite: Promise<unknown> = Promise.resolve();
  const stopLiveSave = async () => {
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = null;
    await liveWrite;
  };

  if (LIVE_SAVE.includes(input.kind) && runtime.contentId) {
    const contentId = runtime.contentId;
    liveTimer = setInterval(() => {
      const output = store().tasks[taskId]?.output ?? "";
      if (!output || output === liveSaved) return;
      liveSaved = output;
      const markdown = sanitizeVLCitationsInMarkdown(output, {
        allowedResourceIds: input.resourceIds,
        databaseName: input.mainDbName,
        projectId: input.projectId,
      });
      liveWrite = liveWrite
        .then(() => commands.replaceContent(contentId, { markdown }))
        .catch(error => console.error("[vl-task] 中途保存失败", error));
    }, 3000);
  }

  const openTaskResult = () => {
    useSettingsStore.getState().closeSettings();
    openPage("vibe-learning-detail", { id: input.projectId });
    const latestTask = store().tasks[taskId];
    const target: VLOpenTarget =
      latestTask?.noteId !== undefined
        ? { kind: "note", id: latestTask.noteId }
        : latestTask?.quizSetId !== undefined
          ? { kind: "quiz", id: latestTask.quizSetId }
          : latestTask?.plugin
            ? { kind: "plugin-output", id: latestTask.plugin.entityId }
            : { kind: "task", id: taskId };
    store().requestOpen(input.projectId, target);
  };

  const finish = (patch: Partial<VLTask>) => {
    if (liveTimer) clearInterval(liveTimer);
    writer.flush();
    store().patch(taskId, { ...patch, phaseSource: "builtin", finishedAt: Date.now() });
    store().bumpProducts(input.projectId);
    evictOldFinishedRuntimes(taskId);
    const completedTask = store().tasks[taskId];
    const title = completedTask?.title || input.title || aiNotifyText("notebook.untitledProduct");
    const isOnNotebook = () =>
      isViewingPage("vibe-learning-detail", params => Number(params.id) === input.projectId);
    if (patch.status === "succeeded" && input.kind === "plugin")
      dismissAiNotice(`vl-task:${taskId}`);
    if (patch.status === "succeeded" && input.kind !== "plugin") {
      notifyAiTask({
        id: `vl-task:${taskId}`,
        title: aiNotifyText("notebook.doneTitle", { title }),
        body: aiNotifyText("notebook.doneBody"),
        source: aiNotifyText("source.notebook"),
        icon: "sparkles",
        tone: "ok",
        databaseName: input.mainDbName,
        isOnSurface: isOnNotebook,
        actions: [
          {
            label: aiNotifyText("action.view"),
            primary: true,
            reveal: true,
            onClick: openTaskResult,
          },
        ],
      });
    } else if (patch.status === "failed") {
      notifyAiTask({
        id: `vl-task:${taskId}`,
        title: aiNotifyText("notebook.failedTitle", { title }),
        body: patch.error,
        source: aiNotifyText("source.notebook"),
        icon: "sparkles",
        tone: "danger",
        sticky: true,
        databaseName: input.mainDbName,
        isOnSurface: isOnNotebook,
        actions: [
          {
            label: aiNotifyText("action.view"),
            reveal: true,
            onClick: openTaskResult,
          },
          {
            label: aiNotifyText("action.retry"),
            primary: true,
            onClick: () => retryVLTask(taskId),
          },
        ],
      });
    }
  };

  let content: string;
  try {
    const request = buildRequest(input, currentHtml, runtime);
    if (runtime.cancelled) throw new DOMException("已停止", "AbortError");
    content = await new Promise<string>((resolve, reject) => {
      const signal = runtime.abort.signal;
      let settled = false;
      const canReceive = () =>
        !settled && !runtime.cancelled && !signal?.aborted && runtimes.get(taskId) === runtime;
      const stopped = () => {
        settled = true;
        reject(signal?.reason ?? new DOMException("任务已停止", "AbortError"));
      };
      if (signal?.aborted) {
        stopped();
        return;
      }
      signal?.addEventListener("abort", stopped, { once: true });
      runGenerationTask(
        config.provider,
        config.model,
        request,
        {
          onController: controller => {
            runtime.controller = controller;
            if (runtime.cancelled || signal?.aborted) controller.abort();
            else signal?.addEventListener("abort", () => controller.abort(), { once: true });
          },
          onReasoning: (text, turnId) =>
            canReceive() &&
            writer.queue(t => ({
              phase: "reasoning",
              phaseSource: "builtin",
              turns: upsertTurn(t.turns, turnId, turn => ({
                ...turn,
                reasoning: text,
                reasoningStart: turn.reasoningStart ?? Date.now(),
              })),
            })),
          onToolCallsUpdate: (executions, turnId) =>
            canReceive() &&
            writer.queue(t => ({
              phaseSource: "builtin",
              phase:
                runtime.ppt && executions.at(-1)?.toolName === "ppt_check"
                  ? "checking-presentation"
                  : runtime.ppt && executions.at(-1)?.toolName.startsWith("ppt_")
                    ? "arranging-pages"
                    : "reading-resources",
              turns: upsertTurn(t.turns, turnId, turn => ({
                ...turn,
                tools: executions,
                reasoningEnd: turn.reasoningStart ? (turn.reasoningEnd ?? Date.now()) : undefined,
              })),
            })),
          onUpdate: (text, turnId) =>
            canReceive() &&
            writer.queue(t => ({
              phase: "writing",
              phaseSource: "builtin",
              output: text,
              quizPrompts: input.kind === "quiz" ? parsePartialQuizPrompts(text) : t.quizPrompts,
              turns: upsertTurn(t.turns, turnId, turn => ({
                ...turn,
                text,
                reasoningEnd: turn.reasoningStart ? (turn.reasoningEnd ?? Date.now()) : undefined,
              })),
            })),
          onUsage: usage =>
            runtimes.get(taskId) === runtime &&
            writer.queue(t => ({ outputTokens: t.outputTokens + (usage.outputTokens || 0) })),
          onFinish: text => {
            signal?.removeEventListener("abort", stopped);
            if (!canReceive()) {
              stopped();
              return;
            }
            settled = true;
            resolve(text);
          },
          onError: error => {
            signal?.removeEventListener("abort", stopped);
            settled = true;
            reject(error);
          },
        },
        {
          workspaceCwd: runtime.ppt?.workspace.cwd,
          additionalTools: taskTools.map(item => ({
            type: "function",
            risk: item.risk,
            function: {
              name: item.name,
              description: item.description,
              parameters: item.parameters as Record<string, unknown>,
            },
          })),
          databaseName: input.mainDbName,
          executeToolCall: async (call, options) => {
            const selected = taskTools.find(item => item.name === call.function.name);
            if (!selected) return null;
            let args: Record<string, unknown>;
            try {
              args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
            } catch (error) {
              return {
                content: `工具参数不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
                isParameterError: true,
              };
            }
            const result = await selected.executor(args, {
              toolName: selected.name,
              toolCallId: call.id,
              source: "vibe-learning",
              databaseName: input.mainDbName,
              signal: options?.signal,
            });
            if (runtime.ppt && !runtime.cancelled)
              store().patch(taskId, { pptProgress: runtime.ppt.workspace.progress });
            return typeof result === "string" ? { content: result } : (result ?? { content: "" });
          },
        },
        config.thinkingLevel
      );
    });
  } catch (error) {
    await stopLiveSave();
    await closeRuntimeWorkspace(runtime);
    // 已写出的正文照常落库（仅半截也可用的类型），产物不白费
    const partial = store().tasks[taskId]?.output ?? "";
    if (partial && KEEP_PARTIAL.includes(input.kind)) {
      await persist(taskId, runtime, partial).catch(e =>
        console.error("[vl-task] 保存已输出部分失败", e)
      );
    }
    await failPluginOutput(runtime, error);
    if (runtime.cancelled) finish({ status: "cancelled", phase: "stopped" });
    else
      finish({
        status: "failed",
        phase: "failed",
        error: (error as Error).message || "生成失败",
        errorCode:
          error instanceof NotebookUiError
            ? error.messageKey
            : (error as Error).message
              ? undefined
              : "task.generateFailed",
        errorValues: error instanceof NotebookUiError ? error.values : undefined,
      });
    return;
  }

  try {
    await stopLiveSave();
    writer.flush();
    store().patch(taskId, { output: content, phase: "saving", phaseSource: "builtin" });
    await persist(taskId, runtime, content);
    finish({ status: "succeeded", phase: "completed" });
  } catch (error) {
    await closeRuntimeWorkspace(runtime);
    await failPluginOutput(runtime, error);
    if (runtime.cancelled) finish({ status: "cancelled", phase: "stopped" });
    else
      finish({
        status: "failed",
        phase: "failed",
        error: (error as Error).message || "保存失败",
        errorCode:
          error instanceof NotebookUiError
            ? error.messageKey
            : (error as Error).message
              ? undefined
              : "task.saveFailed",
        errorValues: error instanceof NotebookUiError ? error.values : undefined,
      });
  }
}

/** 插件产物没生成完：告诉插件清理占位或标为失败 */
async function failPluginOutput(runtime: Runtime, error: unknown) {
  const { plugin } = runtime.input;
  if (!plugin || !runtime.plan) return;
  try {
    await plugin.output.definition.fail?.({
      entity: runtime.plan.entity,
      reason: runtime.cancelled ? "cancelled" : "failed",
      message: runtime.cancelled ? "已停止" : (error as Error)?.message || "生成失败",
    });
  } catch (e) {
    console.error("[vl-task] 通知插件失败", e);
  }
}

/** 按类型把模型输出写进产物 */
async function persist(taskId: string, runtime: Runtime, content: string) {
  const { input, contentId } = runtime;
  const commands = commandsFor(input.mainDbName, runtime.abort.signal);
  const task = useVLTaskStore.getState().tasks[taskId];
  if (runtime.ppt && contentId) {
    const { workspace, original, revision } = runtime.ppt;
    const { nodes, title } = workspace.result(original);
    const saved = await commands.replaceContent(contentId, { nodes }, revision);
    if (!saved) throw new NotebookUiError("task.pptDeleted", "演示文稿已被删除");
    if (task?.noteId) {
      await commands.updateVLNote({ id: task.noteId, title });
      useVLTaskStore.getState().patch(taskId, { title });
    }
    await workspace.close();
    runtime.ppt = undefined;
    return;
  }
  switch (input.kind) {
    case "outline":
    case "highlights":
    case "article": {
      if (contentId) {
        const sanitized = sanitizeVLCitationsInMarkdown(content.trim(), {
          allowedResourceIds: input.resourceIds,
          databaseName: input.mainDbName,
          projectId: input.projectId,
        });
        await commands.replaceContent(contentId, { markdown: sanitized });
      }
      return;
    }
    case "mindmap":
      if (contentId) {
        await commands.replaceContent(contentId, {
          markdown: stripVLCitationDirectives(content.trim()),
        });
      }
      return;
    case "ppt":
    case "ppt_edit":
      throw new NotebookUiError("task.uncheckedPpt", "缺少已检查的演示文稿");
    case "report":
    case "report_edit": {
      const cleanedHtml = cleanReportHtmlContent(content);
      if (!cleanedHtml.trim()) throw new NotebookUiError("task.htmlEmpty", "没有解析出可用的 HTML");
      if (!contentId) return;
      const html = sanitizeVLCitationsInHtml(cleanedHtml, {
        retainedCitations: runtime.reportCitations,
        allowedResourceIds: input.resourceIds,
        databaseName: input.mainDbName,
        projectId: input.projectId,
      });
      await commands.replaceContent(contentId, { markdown: htmlNoteMarkdown(html) });
      const title = htmlTitle(html);
      if (task?.noteId && title) {
        await commands.updateVLNote({ id: task.noteId, title });
        useVLTaskStore.getState().patch(taskId, { title });
      }
      return;
    }
    case "quiz": {
      const quizSetId = task?.quizSetId;
      if (!quizSetId) return;
      const items = parseQuizResponse(content, {
        allowedResourceIds: input.resourceIds,
        databaseName: input.mainDbName,
        projectId: input.projectId,
      });
      if (items.length === 0) throw new NotebookUiError("task.noQuestions", "没有解析出题目");
      await commands.createVLQuizItemsBatch(
        items.map((item, index) => ({
          quizSetId,
          type: item.type,
          prompt: item.prompt,
          detail: item.detail,
          data: item.data,
          tags: item.tags,
          difficulty: item.difficulty,
          sortOrder: index,
        }))
      );
      void invalidateQuizzes(queryClient, input.mainDbName);
      return;
    }
    case "plugin": {
      const { plugin } = input;
      if (!plugin || !runtime.plan)
        throw new NotebookUiError("task.pluginPlanMissing", "插件产物缺少任务说明");
      const patch = useVLTaskStore.getState().patch;
      await plugin.output.definition.complete({
        entity: runtime.plan.entity,
        text: content,
        task: {
          phase: text => patch(taskId, { phase: String(text).slice(0, 60), phaseSource: "plugin" }),
          progress: (done, total) =>
            patch(taskId, {
              progress: total > 0 ? { done: Math.max(0, done), total } : undefined,
            }),
        },
        signal: runtime.abort.signal,
      });
      return;
    }
  }
}
