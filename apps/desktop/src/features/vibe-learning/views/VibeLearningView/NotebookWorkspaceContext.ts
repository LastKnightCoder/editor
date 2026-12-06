/**
 * Notebook 工作区上下文：集中共享当前学习空间的基础实体与稳定动作，
 * 避免 VibeLearningView 向目录、阅读区、产物舞台逐层透传 20+ props。
 */

import { createContext, useContext } from "react";
import type { RegisteredPluginNotebookOutput } from "@/app/plugins/notebook-outputs";
import type { VibeLearningProject } from "@/types";
import type { VLNote, VLResource } from "@/types/vibe-learning";
import type { VLCitationTarget } from "@/utils/vlCitation";
import type { GenerateAppKey } from "./appMeta";
import type { NotebookChatQuote } from "./ChatPanel";
import type { NotebookChatScope } from "./useNotebookChatScope";

export interface NotebookWorkspaceContextValue {
  projectId: number;
  mainDbName: string;
  project: VibeLearningProject;
  resources: VLResource[];
  notes: VLNote[];
  scope: NotebookChatScope;
  chatOpen: boolean;
  toggleChat: () => void;
  closeStage: () => void;
  refreshResources: () => Promise<void>;
  refreshNotes: () => Promise<void>;
  onCitationClick: (target: VLCitationTarget) => void;
  onAskQuote: (quote: NotebookChatQuote) => void;
  generate: (key: GenerateAppKey, resourceId?: number) => void;
  generateOutput: (output: RegisteredPluginNotebookOutput, resourceId?: number) => void;
  editPPT: (note: VLNote) => void;
  editReport: (note: VLNote) => void;
  openUpgrade: (mode?: "missing" | "cards-only" | "all") => void;
  openSearch: () => void;
}

const NotebookWorkspaceContext = createContext<NotebookWorkspaceContextValue | null>(null);

export const NotebookWorkspaceProvider = NotebookWorkspaceContext.Provider;

export function useOptionalNotebookWorkspace(): NotebookWorkspaceContextValue | null {
  return useContext(NotebookWorkspaceContext);
}

export function useNotebookWorkspace(): NotebookWorkspaceContextValue {
  const ctx = useContext(NotebookWorkspaceContext);
  if (!ctx) {
    throw new Error("useNotebookWorkspace 必须在 NotebookWorkspaceProvider 内使用");
  }
  return ctx;
}
