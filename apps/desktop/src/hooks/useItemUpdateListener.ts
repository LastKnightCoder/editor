import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import useSettingStore from "@/stores/useSettingStore";
import { getCardById, findOneArticle, getProjectItemById, getContentById } from "@/commands";
import {
  defaultCardEventBus,
  defaultArticleEventBus,
  defaultProjectItemEventBus,
  defaultContentEventBus,
} from "@/utils";
import { currentCommandScope, type CommandScope } from "@/services/command-context";
import { on, off } from "@/electron";
import { useCreation } from "ahooks";
import type { IpcRendererEvent } from "electron";

// 辅助窗口也会收到广播，只有已连上同一资料库的窗口才能回读实体。
function receivesUpdate(databaseName: string, expected?: CommandScope) {
  const name = databaseName.replace(/\.db$/, "");
  const scope = currentCommandScope();
  return (
    scope?.databaseName?.replace(/\.db$/, "") === name &&
    (!expected || (scope?.connectionId === expected.connectionId && !expected.signal?.aborted)) &&
    useSettingStore.getState().setting.database.active.replace(/\.db$/, "") === name
  );
}

export const useItemUpdateListener = () => {
  const client = useQueryClient();
  const cardEventBus = useCreation(() => defaultCardEventBus.createEditor(), []);
  const articleEventBus = useCreation(() => defaultArticleEventBus.createEditor(), []);
  const projectItemEventBus = useCreation(() => defaultProjectItemEventBus.createEditor(), []);
  const contentEventBus = useCreation(() => defaultContentEventBus.createEditor(), []);

  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    const pending = new Map<string, number>();
    const readUpdate = async <T>(
      key: string,
      databaseName: string,
      read: () => Promise<T | null>,
      publish: (entity: T) => void
    ) => {
      if (!receivesUpdate(databaseName)) return;
      const scope = currentCommandScope();
      const ticket = ++sequence;
      pending.set(key, ticket);
      try {
        const entity = await read();
        if (
          !disposed &&
          pending.get(key) === ticket &&
          receivesUpdate(databaseName, scope) &&
          entity
        ) {
          publish(entity);
        }
      } catch (error) {
        if (!disposed && pending.get(key) === ticket && receivesUpdate(databaseName, scope))
          console.error("回读实体更新失败:", error);
      } finally {
        if (pending.get(key) === ticket) pending.delete(key);
      }
    };
    const handleCardUpdated = async (
      _e: IpcRendererEvent,
      data: { cardId: number; databaseName: string }
    ) => {
      await readUpdate(
        `card:${data.cardId}`,
        data.databaseName,
        () => getCardById(data.cardId),
        card => cardEventBus.publishCardEvent("card:updated", card)
      );
    };

    const handleArticleUpdated = async (
      _e: IpcRendererEvent,
      data: { articleId: number; databaseName: string }
    ) => {
      await readUpdate(
        `article:${data.articleId}`,
        data.databaseName,
        () => findOneArticle(data.articleId),
        article => articleEventBus.publishArticleEvent("article:updated", article)
      );
    };

    const handleProjectItemUpdated = async (
      _e: IpcRendererEvent,
      data: { projectItemId: number; databaseName: string }
    ) => {
      await readUpdate(
        `project-item:${data.projectItemId}`,
        data.databaseName,
        () => getProjectItemById(data.projectItemId),
        projectItem =>
          projectItemEventBus.publishProjectItemEvent("project-item:updated", projectItem)
      );
    };

    const handleContentUpdated = async (
      _e: IpcRendererEvent,
      data: { contentId: number; databaseName: string }
    ) => {
      await readUpdate(
        `content:${data.contentId}`,
        data.databaseName,
        () => getContentById(data.contentId),
        content => contentEventBus.publishContentEvent("content:updated", content)
      );
    };

    const handleWhiteboardUpdated = (
      _e: IpcRendererEvent,
      data: { whiteboardId: number; databaseName: string }
    ) => {
      if (!receivesUpdate(data.databaseName)) return;
      void client.invalidateQueries({ queryKey: ["whiteboards"] });
      void client.invalidateQueries({ queryKey: ["projects", "ref-white-boards"] });
    };

    const handlePdfUpdated = (_event: unknown, data: { databaseName: string }) => {
      if (receivesUpdate(data.databaseName)) void client.invalidateQueries({ queryKey: ["pdfs"] });
    };
    const handleProjectUpdated = (
      _event: unknown,
      data: { databaseName: string; projectId: number }
    ) => {
      if (!receivesUpdate(data.databaseName)) return;
      void client.invalidateQueries({ queryKey: ["projects", "list"] });
      void client.invalidateQueries({ queryKey: ["projects", "item-counts"] });
      void client.invalidateQueries({ queryKey: ["projects", "detail", data.projectId] });
      void client.invalidateQueries({ queryKey: ["projects", "tree", data.projectId] });
    };

    const handleDatabaseItemDeleted = (
      _event: unknown,
      data: { databaseName: string; deletedItemId?: number }
    ) => {
      if (data.deletedItemId === undefined || !receivesUpdate(data.databaseName)) return;
      const detail = { queryKey: ["databases", "detail", data.deletedItemId], exact: true };
      void client.cancelQueries(detail);
      client.setQueryData(detail.queryKey, null);
      const lists = { queryKey: ["databases", "list"] };
      void client.cancelQueries(lists);
      void client.invalidateQueries(lists);
    };

    on("query-database:changed", handleDatabaseItemDeleted);
    on("pdf:updated", handlePdfUpdated);
    on("project:updated", handleProjectUpdated);
    on("whiteboard:updated", handleWhiteboardUpdated);
    on("card:updated", handleCardUpdated);
    on("article:updated", handleArticleUpdated);
    on("project-item:updated", handleProjectItemUpdated);
    on("content:updated", handleContentUpdated);
    return () => {
      off("query-database:changed", handleDatabaseItemDeleted);
      off("pdf:updated", handlePdfUpdated);
      off("project:updated", handleProjectUpdated);
      disposed = true;
      pending.clear();
      off("whiteboard:updated", handleWhiteboardUpdated);
      off("card:updated", handleCardUpdated);
      off("article:updated", handleArticleUpdated);
      off("project-item:updated", handleProjectItemUpdated);
      off("content:updated", handleContentUpdated);
    };
  }, [client, cardEventBus, articleEventBus, projectItemEventBus, contentEventBus]);
};
