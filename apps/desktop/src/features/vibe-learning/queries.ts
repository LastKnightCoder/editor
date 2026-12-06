/**
 * Notebook 模块数据源（统一 React Query + databaseQueryKey 隔离）。
 * 查询键保留 ["vibe-learning", "list" | "plugin-outputs", ...] 前缀以兼容跨域失效。
 */

import { useCallback, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { off, on } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { databaseQueryKey } from "@/services/command-context";
import { listNotebookPluginOutputs } from "@/commands/plugin-entities";
import { getVLNotesByProjectId, getVLResourcesByProjectId } from "@/commands/vibe-learning";
import type { DomainEventMessage } from "@/types/domain-events";
import type { PluginEntityRecord } from "@/types/plugin-entities";
import type { VLNote, VLResource } from "@/types/vibe-learning";
import {
  listVibeLearningProjects,
  getVibeLearningProject,
  getVibeLearningProjectSource,
  createVibeLearningProject,
  updateVibeLearningProject,
  deleteVibeLearningProject,
  recordVibeLearningProjectOpen,
} from "@/commands/vibe-learning-project";
import type {
  VibeLearningOpenedItem,
  VibeLearningProject,
  VibeLearningProjectSummary,
} from "@/types";
import type { CockpitMutations } from "@/features/shared/cockpit/types";

const dbId = (database: string) => database.replace(/\.db$/, "");

export const notebookKeys = {
  all: ["vibe-learning"] as const,
  listPrefix: ["vibe-learning", "list"] as const,
  list: (database: string, connectionId?: string) =>
    databaseQueryKey(["vibe-learning", "list", dbId(database)] as const, connectionId),
  detail: (database: string, id: number, connectionId?: string) =>
    databaseQueryKey(["vibe-learning", "detail", dbId(database), id] as const, connectionId),
  resources: (database: string, projectId: number, connectionId?: string) =>
    databaseQueryKey(
      ["vibe-learning", "resources", dbId(database), projectId] as const,
      connectionId
    ),
  notes: (database: string, projectId: number, connectionId?: string) =>
    databaseQueryKey(["vibe-learning", "notes", dbId(database), projectId] as const, connectionId),
  source: (database: string, projectId: number, connectionId?: string) =>
    databaseQueryKey(["vibe-learning", "source", dbId(database), projectId] as const, connectionId),
  pluginOutputsBase: (database: string, notebookId: number) =>
    ["vibe-learning", "plugin-outputs", dbId(database), notebookId] as const,
  pluginOutputs: (database: string, notebookId: number, version: number, connectionId?: string) =>
    databaseQueryKey(
      ["vibe-learning", "plugin-outputs", dbId(database), notebookId, version] as const,
      connectionId
    ),
};

/* 空值兜底用模块级常量：?? [] 每次渲染新建引用会击穿下游 useMemo deps 链 */
const EMPTY_ITEMS: VibeLearningProjectSummary[] = [];
const EMPTY_RESOURCES: VLResource[] = [];
const EMPTY_NOTES: VLNote[] = [];
const EMPTY_OUTPUTS: PluginEntityRecord[] = [];

export function useNotebookUpdates(projectId?: number, refreshResources?: () => void) {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const queryClient = useQueryClient();
  useEffect(() => {
    const changed = (_event: unknown, update: { databaseName: string; projectId: number }) => {
      if (dbId(update.databaseName) !== dbId(databaseName)) return;
      void queryClient.invalidateQueries({ queryKey: notebookKeys.all });
      if (update.projectId === projectId) refreshResources?.();
    };
    on("vibe-learning:updated", changed);
    return () => off("vibe-learning:updated", changed);
  }, [databaseName, projectId, queryClient, refreshResources]);
}

export function useVibeLearningSnapshot(): {
  items: VibeLearningProjectSummary[];
  loading: boolean;
} {
  useNotebookUpdates();
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const query = useQuery({
    queryKey: notebookKeys.list(databaseName, connectionId),
    queryFn: listVibeLearningProjects,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  return { items: query.data ?? EMPTY_ITEMS, loading: query.isPending };
}

/** 记录打开：进入 Notebook 或切换资料 / 笔记各记一次；item 缺省时保留上次打开的条目 */
export function useRecordVibeLearningOpen(
  id: number,
  item: VibeLearningOpenedItem | undefined,
  ready: boolean
) {
  const queryClient = useQueryClient();
  const kind = item?.kind;
  const itemId = item?.id;
  useEffect(() => {
    if (!ready) return;
    recordVibeLearningProjectOpen(
      id,
      kind && itemId !== undefined ? { kind, id: itemId } : undefined
    )
      .then(() => queryClient.invalidateQueries({ queryKey: notebookKeys.listPrefix }))
      .catch(error => console.error("[vibe-learning] 记录打开失败", error));
  }, [id, kind, itemId, ready, queryClient]);
}

export function useVibeLearningDetail(id: number): {
  project: VibeLearningProject | null;
  loading: boolean;
} {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const query = useQuery({
    queryKey: notebookKeys.detail(databaseName, id, connectionId),
    queryFn: () => getVibeLearningProject(id),
    enabled: Number.isFinite(id) && id > 0,
    staleTime: 60_000,
  });
  return { project: query.data ?? null, loading: query.isPending };
}

export function useVLResources(projectId: number): {
  resources: VLResource[];
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => notebookKeys.resources(databaseName, projectId, connectionId),
    [databaseName, projectId, connectionId]
  );
  const query = useQuery({
    queryKey,
    queryFn: () => getVLResourcesByProjectId(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
    staleTime: 30_000,
  });
  const refresh = useCallback(async () => {
    await queryClient.refetchQueries({ queryKey, exact: true });
  }, [queryClient, queryKey]);
  return {
    resources: query.data ?? EMPTY_RESOURCES,
    loading: query.isPending,
    refresh,
  };
}

export function useVLNotes(projectId: number): {
  notes: VLNote[];
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => notebookKeys.notes(databaseName, projectId, connectionId),
    [databaseName, projectId, connectionId]
  );
  const query = useQuery({
    queryKey,
    queryFn: () => getVLNotesByProjectId(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
    staleTime: 30_000,
  });
  const refresh = useCallback(async () => {
    await queryClient.refetchQueries({ queryKey, exact: true });
  }, [queryClient, queryKey]);
  return {
    notes: query.data ?? EMPTY_NOTES,
    loading: query.isPending,
    refresh,
  };
}

export function useVibeLearningProjectSource(projectId: number) {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  return useQuery({
    queryKey: notebookKeys.source(databaseName, projectId, connectionId),
    queryFn: () => getVibeLearningProjectSource(projectId),
    enabled: Number.isFinite(projectId) && projectId > 0,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useVibeLearningMutations(): CockpitMutations {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const queryClient = useQueryClient();
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: notebookKeys.all });

  const patch = async (id: number, changes: Partial<VibeLearningProject>) => {
    const project = await findProject(queryClient, databaseName, connectionId, id);
    if (!project) return;
    await updateVibeLearningProject({ ...project, ...changes });
    invalidate();
  };

  return {
    async create({ title, desc }) {
      const created = await createVibeLearningProject({ title, desc });
      invalidate();
      return created;
    },
    async updateInfo(id, title, desc) {
      await patch(id, { title, desc });
    },
    async togglePin(id, pinned) {
      await patch(id, { pinned });
    },
    async setArchived(id, archived) {
      // 归档即退出活跃空间，同时清置顶（置顶段不再捞起）
      await patch(id, archived ? { archived, pinned: false } : { archived });
    },
    async remove(id) {
      /* 先释放学习对话的宿主会话与运行态（与删 PDF 同理）：主进程删项目时连对话文件一起删，
         宿主还开着的话会往已删的文件里继续写 */
      const { default: useChatSessionStore } = await import("@/stores/useChatSessionStore");
      await useChatSessionStore
        .getState()
        .releaseBucket({ scope: "vibe-learning-chat", domainRef: String(id) });
      await deleteVibeLearningProject(id);
      invalidate();
    },
  };
}

/** 优先取列表缓存中的实例（免一次 IPC）；未命中再单独拉取 */
async function findProject(
  queryClient: ReturnType<typeof useQueryClient>,
  databaseName: string,
  connectionId: string | undefined,
  id: number
): Promise<VibeLearningProject | null> {
  const cached = queryClient.getQueryData<VibeLearningProjectSummary[]>(
    notebookKeys.list(databaseName, connectionId)
  );
  const hit = cached?.find(item => item.id === id);
  if (hit) return hit;
  return getVibeLearningProject(id);
}

/**
 * Notebook 的插件产物（经 output 关联指向它的插件实体）。插件实体增删改、同步下载替换库时刷新；
 * 插件自己改名、删除也会经业务事件反映到列表。
 */
export function useNotebookPluginOutputs(
  databaseName: string,
  notebookId: number,
  version: number
) {
  const connectionId = useDatabaseConnectionId(databaseName);
  const queryClient = useQueryClient();
  const baseKey = useMemo(
    () => notebookKeys.pluginOutputsBase(databaseName, notebookId),
    [databaseName, notebookId]
  );
  useEffect(() => {
    const handle = (_event: unknown, message: DomainEventMessage) => {
      if (dbId(message.databaseName) !== dbId(databaseName)) return;
      if (message.events.some(e => e.type.startsWith("entity.") || e.type === "workspace.reset"))
        void queryClient.invalidateQueries({ queryKey: baseKey });
    };
    on("domain-events", handle);
    return () => off("domain-events", handle);
  }, [databaseName, baseKey, queryClient]);
  const query = useQuery({
    queryKey: notebookKeys.pluginOutputs(databaseName, notebookId, version, connectionId),
    queryFn: () => listNotebookPluginOutputs(databaseName, notebookId),
    enabled: !!databaseName && notebookId > 0,
    placeholderData: previous => previous,
  });
  return {
    outputs: query.data ?? EMPTY_OUTPUTS,
    ready: query.isSuccess && !query.isPlaceholderData,
  };
}
