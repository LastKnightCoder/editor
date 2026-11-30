import { useEffect, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getProjectItemsByIds } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { databaseQueryKey } from "@/services/command-context";
import { defaultContentEventBus, defaultProjectItemEventBus } from "@/utils/event-bus";
import type { IContent, ProjectItem, ProjectTreeItem } from "@/types";
import { preparedProjectTreeItem, projectTreeItem } from "./projectTreeItem";

const rowCommands = { getProjectItemsByIds };

export function useProjectTreeRowItems(
  database: string,
  projectId: number,
  wanted: ProjectTreeItem[]
) {
  const client = useQueryClient();
  const { commands, connectionId } = useDatabaseCommands(rowCommands, database);
  const key = useMemo(
    () => databaseQueryKey(["projects", "tree-rows", projectId, database], connectionId),
    [projectId, database, connectionId]
  );
  const retained = useMemo(() => ({ items: new Map<number, ProjectItem>() }), [key]);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => retained.items,
    enabled: false,
    staleTime: Infinity,
    gcTime: 30_000,
    initialData: () => retained.items,
  });
  retained.items = query.data;
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const idsKey = JSON.stringify(
    [...new Map(wanted.map(item => [item.id, item])).values()]
      .sort((a, b) => a.id - b.id)
      .map(item => [item.id, item.createTime, item.contentId])
  );
  const incoming = useMemo(() => new Map<number, ProjectItem>(), [key]);
  const contentUpdates = useMemo(() => new Map<number, IContent>(), [key]);
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const force = useRef(true);
  const retry = useMemoizedFn(() => {
    force.current = true;
    setAttempt(value => value + 1);
  });
  useEffect(
    () => () => {
      force.current = true;
    },
    []
  );
  const applyContent = (item: ProjectItem): ProjectItem => {
    const content = contentUpdates.get(item.contentId);
    return content && content.updateTime >= (item.contentUpdateTime ?? item.updateTime)
      ? {
          ...item,
          content: content.content,
          count: content.count,
          contentUpdateTime: content.updateTime,
          updateTime: Math.max(item.updateTime, content.updateTime),
        }
      : item;
  };
  useEffect(() => {
    let active = true;
    const ids = new Set(wantedRef.current.map(item => item.id));
    const current = client.getQueryData<Map<number, ProjectItem>>(key) ?? retained.items;
    const expected = new Map(wantedRef.current.map(item => [item.id, item]));
    const missing = [...ids].filter(
      id =>
        force.current ||
        !current.has(id) ||
        current.get(id)?.contentId !== expected.get(id)?.contentId ||
        current.get(id)?.createTime !== expected.get(id)?.createTime
    );
    const kept = new Map([...current].filter(([id]) => ids.has(id)));
    if (kept.size !== current.size) client.setQueryData(key, kept);
    for (const id of incoming.keys()) if (!ids.has(id)) incoming.delete(id);
    const contentIds = new Set(wantedRef.current.map(item => item.contentId));
    for (const id of contentUpdates.keys()) if (!contentIds.has(id)) contentUpdates.delete(id);
    setError(undefined);
    if (!missing.length) return;
    force.current = false;
    const frame = requestAnimationFrame(() => {
      void commands
        .getProjectItemsByIds(missing)
        .then(items => {
          if (!active) return;
          const latest = client.getQueryData<Map<number, ProjectItem>>(key) ?? kept;
          const next = new Map([...latest].filter(([id]) => ids.has(id)));
          for (const item of items) {
            const update = incoming.get(item.id) ?? next.get(item.id);
            next.set(
              item.id,
              applyContent(update ? preparedProjectTreeItem(projectTreeItem(update), item) : item)
            );
          }
          client.setQueryData(key, next);
          if (missing.some(id => !next.has(id))) {
            void client.invalidateQueries({ queryKey: ["projects", "tree", projectId, database] });
          }
        })
        .catch(reason => {
          if (!active) return;
          console.error("读取可见项目条目失败:", reason);
          setError(reason);
        });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [client, commands, key, idsKey, attempt]);
  useEffect(() => {
    const unsubscribeItem = defaultProjectItemEventBus.subscribe(
      "project-item:updated",
      ({ projectItem }) => {
        if (!wantedRef.current.some(item => item.id === projectItem.id)) return;
        const previous = incoming.get(projectItem.id);
        if (
          previous &&
          (previous.metadataUpdateTime ?? previous.updateTime) >
            (projectItem.metadataUpdateTime ?? projectItem.updateTime)
        )
          return;
        incoming.set(projectItem.id, projectItem);
        client.setQueryData<Map<number, ProjectItem>>(key, items => {
          if (
            !items?.has(projectItem.id) ||
            (items.get(projectItem.id)?.metadataUpdateTime ??
              items.get(projectItem.id)?.updateTime ??
              0) > (projectItem.metadataUpdateTime ?? projectItem.updateTime)
          )
            return items;
          const next = new Map(items);
          const current = items.get(projectItem.id)!;
          next.set(
            projectItem.id,
            applyContent(
              current.contentId === projectItem.contentId
                ? preparedProjectTreeItem(projectTreeItem(projectItem), current)
                : projectItem
            )
          );
          return next;
        });
      }
    );
    const unsubscribeContent = defaultContentEventBus.subscribe(
      "content:updated",
      ({ content }) => {
        if (!wantedRef.current.some(item => item.contentId === content.id)) return;
        if ((contentUpdates.get(content.id)?.updateTime ?? 0) > content.updateTime) return;
        contentUpdates.set(content.id, content);
        client.setQueryData<Map<number, ProjectItem>>(key, items => {
          if (!items) return items;
          let next = items;
          for (const [id, item] of items) {
            if (
              item.contentId !== content.id ||
              (item.contentUpdateTime ?? item.updateTime) > content.updateTime
            )
              continue;
            if (next === items) next = new Map(items);
            next.set(id, applyContent(item));
          }
          return next;
        });
      }
    );
    return () => {
      unsubscribeItem();
      unsubscribeContent();
    };
  }, [client, key, incoming, contentUpdates]);
  return { items: query.data, error, retry };
}
