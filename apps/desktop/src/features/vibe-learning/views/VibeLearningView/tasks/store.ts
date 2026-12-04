import type { TranslationValues } from "@tau/i18n";
import type { NotebookMessageKey } from "../../../i18n";
/**
 * Vibe Learning 生成任务的运行时状态（本次运行内保留，不落库）。
 * 执行器在组件之外写入；目录、阅读区只读订阅。
 */

import { create } from "zustand";
import { getChatDatabase } from "@/services/chatDatabase";
import type { ToolCallExecutionState } from "@/types/llm";
import type { VLCitationTarget } from "@/utils/vlCitation";
import type { GenerateAppKey } from "../appMeta";

/** plugin：插件的 Notebook 输出 */
export type VLTaskKind = GenerateAppKey | "ppt_edit" | "report_edit" | "plugin";
export type VLTaskStatus = "running" | "succeeded" | "failed" | "cancelled";

/** 一轮模型调用：推理 → 工具调用 / 正文 */
export interface VLTaskTurn {
  id: string;
  reasoning: string;
  reasoningStart?: number;
  reasoningEnd?: number;
  tools: ToolCallExecutionState[];
  text: string;
}

export interface VLTask {
  databaseName?: string;
  id: string;
  projectId: number;
  kind: VLTaskKind;
  title: string;
  /** 落库目标：笔记类产物 / 测验集 / 插件产物 */
  noteId?: number;
  quizSetId?: number;
  plugin?: { pluginId: string; kind: string; entityId: number; label: string };
  status: VLTaskStatus;
  /** 内置阶段存稳定标识；插件阶段保留插件提供的原文。 */
  phase: string;
  phaseSource?: "builtin" | "plugin";
  startedAt: number;
  finishedAt?: number;
  error?: string;
  errorCode?: NotebookMessageKey;
  errorValues?: TranslationValues;
  turns: VLTaskTurn[];
  /** 最新一轮的正文（产物的流式中间态） */
  output: string;
  /** 已结束各轮的输出 token 合计 */
  outputTokens: number;
  /** 分步进度（插件产物生成后的处理，如合成语音） */
  progress?: { done: number; total: number };
  /** 测验：已解析出的题干 */
  quizPrompts?: string[];
  pptProgress?: { done: number; total: number };
  resourceNames: string[];
  userPrompt?: string;
}

/** 请阅读区打开的产物或引用定位（对话里的产物卡片 / 工具命中发起，项目页订阅） */
export type VLOpenTarget =
  | { kind: "note"; id: number }
  | { kind: "task"; id: string }
  | { kind: "quiz"; id: number }
  | { kind: "plugin-output"; id: number }
  | { kind: "citation"; citation: VLCitationTarget };

interface VLTaskState {
  tasks: Record<string, VLTask>;
  openRequestSeq: number;
  consumeOpenRequest: (seq: number) => void;
  openRequest: { projectId: number; target: VLOpenTarget; seq: number } | null;
  requestOpen: (projectId: number, target: VLOpenTarget) => void;
  /** 每个项目的产物版本：任务落库后 +1，页面据此刷新列表 */
  productVersion: Record<number, number>;
  put: (task: VLTask) => void;
  patch: (id: string, patch: Partial<VLTask> | ((task: VLTask) => Partial<VLTask>)) => void;
  bumpProducts: (projectId: number) => void;
  remove: (id: string) => void;
}

export const useVLTaskStore = create<VLTaskState>(set => ({
  tasks: {},
  productVersion: {},
  openRequest: null,
  openRequestSeq: 0,
  consumeOpenRequest: seq => set(s => (s.openRequest?.seq === seq ? { openRequest: null } : {})),
  requestOpen: (projectId, target) =>
    set(s => ({
      openRequestSeq: s.openRequestSeq + 1,
      openRequest: { projectId, target, seq: s.openRequestSeq + 1 },
    })),
  put: task => set(s => ({ tasks: { ...s.tasks, [task.id]: task } })),
  patch: (id, patch) =>
    set(s => {
      const task = s.tasks[id];
      if (!task) return s;
      const next = typeof patch === "function" ? patch(task) : patch;
      return { tasks: { ...s.tasks, [id]: { ...task, ...next } } };
    }),
  bumpProducts: projectId =>
    set(s => ({
      productVersion: { ...s.productVersion, [projectId]: (s.productVersion[projectId] ?? 0) + 1 },
    })),
  remove: id =>
    set(s => {
      const next = { ...s.tasks };
      delete next[id];
      return { tasks: next };
    }),
}));

/** 某个产物最近的一次任务（同一篇可能先生成、后 AI 编辑） */
function latest(tasks: Record<string, VLTask>, match: (t: VLTask) => boolean) {
  let found: VLTask | undefined;
  for (const task of Object.values(tasks)) {
    if (
      task.databaseName?.replace(/\.db$/, "") === getChatDatabase() &&
      match(task) &&
      (!found || task.startedAt > found.startedAt)
    )
      found = task;
  }
  return found;
}

export const useNoteTask = (noteId: number | null | undefined) =>
  useVLTaskStore(s => (noteId ? latest(s.tasks, t => t.noteId === noteId) : undefined));

export const useQuizTask = (quizSetId: number | null | undefined) =>
  useVLTaskStore(s => (quizSetId ? latest(s.tasks, t => t.quizSetId === quizSetId) : undefined));

export const usePluginOutputTask = (entityId: number | null | undefined) =>
  useVLTaskStore(s =>
    entityId ? latest(s.tasks, t => t.plugin?.entityId === entityId) : undefined
  );

export const isTaskActive = (task: VLTask | undefined) => task?.status === "running";
