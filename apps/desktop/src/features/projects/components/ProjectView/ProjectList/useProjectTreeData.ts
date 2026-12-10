import { createContext, useContext, useEffect, useMemo } from "react";
import { useCreation, useMemoizedFn } from "ahooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Project, ProjectItem, ProjectTreeItem } from "@/types";
import { defaultProjectItemEventBus } from "@/utils";
import { ProjectTreeData, buildProjectTreeData } from "@/utils/projectTree";
import { projectTreeKey } from "@/features/projects/queries";
import { getProjectTree } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { databaseQueryKey } from "@/services/command-context";
import { projectTreeItem, sameProjectTreeItem } from "./projectTreeItem";
import { countProjectTags } from "./projectTags";

const EMPTY_ITEM_MAP = new Map<number, ProjectTreeItem>();
const treeCommands = { getProjectTree };
const EMPTY_TREE_DATA: ProjectTreeData = {
  nodes: [],
  itemMap: EMPTY_ITEM_MAP,
  nodeMap: new Map(),
  itemNodeMap: new Map(),
};

export const useProjectTreeData = (project: Project | null) => {
  const queryClient = useQueryClient();
  const projectItemEventBus = useCreation(() => defaultProjectItemEventBus.createEditor(), []);
  const database = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(treeCommands, database);

  const projectId = project?.id;
  const pending = useMemo(
    () => new Map<number, ProjectTreeItem>(),
    [projectId, database, connectionId]
  );
  const refreshed = useMemo(() => new Set<string>(), [projectId, database, connectionId]);
  const prefix = useMemo(
    () => [...projectTreeKey(projectId ?? 0), database] as const,
    [projectId, database]
  );
  /* children 指纹编进 key：增删/移动子项后 detail 缓存刷新返回新 children，树自动重拉；
   * 结构变更全部来自显式写操作，staleTime 不设限（Infinity）避免无谓重拉 */
  const childrenKey = (project?.children ?? []).join(",");
  const lastKnown = useMemo(
    () => ({ data: undefined as Map<number, ProjectTreeItem> | undefined }),
    [projectId, database, connectionId]
  );
  const queryKey = databaseQueryKey([...prefix, childrenKey], connectionId);
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      pending.clear();
      const items = await commands.getProjectTree(projectId!);
      const result = new Map(items.map(item => [item.id, projectTreeItem(item)]));
      for (const [id, incoming] of pending) {
        const current = result.get(id);
        if (current && incoming.updateTime >= current.updateTime) result.set(id, incoming);
      }
      return result;
    },
    enabled: projectId != null,
    staleTime: Infinity,
    refetchOnMount: "always",
    placeholderData: () => lastKnown.data,
  });
  if (query.data && !query.isPlaceholderData) lastKnown.data = query.data;
  useEffect(() => {
    if (!query.data || query.isPlaceholderData) return;
    queryClient.removeQueries({
      queryKey: prefix,
      predicate: cached => {
        const scope = cached.queryKey.find(
          part => part && typeof part === "object" && "connectionId" in part
        );
        const candidateConnection =
          scope && typeof scope === "object" && "connectionId" in scope
            ? scope.connectionId
            : undefined;
        return (
          candidateConnection === connectionId &&
          cached.queryKey[4] !== childrenKey &&
          cached.getObserversCount() === 0
        );
      },
    });
  }, [query.data, query.isPlaceholderData, queryClient, prefix, connectionId, childrenKey]);

  const updateItem = useMemoizedFn((projectItem: ProjectItem) => {
    if (projectId == null) return;
    if (
      !projectItem.projects.includes(projectId) &&
      !project?.children.includes(projectItem.id) &&
      !query.data?.has(projectItem.id)
    )
      return;
    const incoming = projectTreeItem(projectItem);
    if (!pending.has(incoming.id) || pending.get(incoming.id)!.updateTime <= incoming.updateTime)
      pending.set(incoming.id, incoming);
    let missingChildren = false;
    queryClient.setQueriesData<Map<number, ProjectTreeItem>>({ queryKey: prefix }, itemMap => {
      const current = itemMap?.get(projectItem.id);
      if (
        !itemMap ||
        !current ||
        current.updateTime > incoming.updateTime ||
        sameProjectTreeItem(current, incoming)
      )
        return itemMap;
      missingChildren ||= projectItem.children.some(id => !itemMap.has(id));
      const next = new Map(itemMap);
      next.set(projectItem.id, incoming);
      return next;
    });
    if (missingChildren) {
      refreshed.add(`${incoming.id}:${incoming.updateTime}:${incoming.children.join(",")}`);
      void queryClient.invalidateQueries({ queryKey: prefix });
    }
  });

  useEffect(() => {
    if (!query.data || query.isFetching) return;
    for (const item of pending.values()) {
      if (!query.data.has(item.id) || !item.children.some(id => !query.data!.has(id))) continue;
      const fingerprint = `${item.id}:${item.updateTime}:${item.children.join(",")}`;
      if (refreshed.has(fingerprint)) continue;
      refreshed.add(fingerprint);
      void queryClient.invalidateQueries({ queryKey: prefix });
      break;
    }
  }, [query.data, query.isFetching, pending, refreshed, queryClient, prefix]);

  /* 其他编辑器/窗口发布条目更新时就地并入缓存（树内已知才替换，未知条目等结构失效重拉） */
  useEffect(() => {
    const unsubscribe = projectItemEventBus.subscribeToOtherEditors(
      "project-item:updated",
      ({ projectItem }) => {
        updateItem(projectItem);
      }
    );
    return () => unsubscribe();
  }, [projectItemEventBus, updateItem]);

  /* invalidate 天然 silent：active query 背景重拉、期间旧数据保持，
   * 与既有调用方的 { silent: true } 约定等价，参数仅为兼容保留 */
  const reload = useMemoizedFn(async (_options?: { silent?: boolean }) => {
    if (projectId == null) return;
    await queryClient.invalidateQueries({ queryKey: prefix });
  });

  const itemMap = query.data ?? lastKnown.data ?? EMPTY_ITEM_MAP;
  const treeData = useMemo<ProjectTreeData>(() => {
    if (!project) return EMPTY_TREE_DATA;
    return buildProjectTreeData(project, itemMap);
  }, [project, itemMap]);
  const tagCounts = useMemo(() => countProjectTags(treeData), [treeData]);
  const loadTagSuggestions = useMemoizedFn(async () => {
    if (!project) return [];
    const items =
      queryClient.getQueryData<Map<number, ProjectTreeItem>>(queryKey) ??
      (await query.refetch({ throwOnError: true })).data;
    if (!items) throw new Error("项目目录尚未加载");
    return countProjectTags(buildProjectTreeData(project, items));
  });

  return {
    loading: projectId != null && query.isPending,
    treeData,
    reload,
    updateItem,
    error: query.error,
    tagCounts,
    loadTagSuggestions,
  };
};

export const ProjectTreeContext = createContext<ReturnType<typeof useProjectTreeData> | null>(null);

export function useProjectTree() {
  const tree = useContext(ProjectTreeContext);
  if (!tree) throw new Error("ProjectTreeContext is required");
  return tree;
}
