import type { ProjectItem } from "@/types";
import { useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { useCreation, useMemoizedFn } from "ahooks";
import {
  getCardById,
  findOneArticle,
  getProjectItemById,
  updateProjectItemMetadata,
} from "@/commands";
import {
  getContentLength,
  defaultCardEventBus,
  defaultArticleEventBus,
  defaultProjectItemEventBus,
} from "@/utils";
import type { Descendant, Editor } from "slate";
import { produce } from "immer";
import { useDraggingStore } from "@/stores/useDraggingStore";
import useSettingStore from "@/stores/useSettingStore";
import { getDatabaseConnection } from "@/services/command-context";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { useDatabaseChangeEffect } from "@/hooks/useDatabaseChangeEffect";
import { ProjectItemMetadataSession } from "./projectItemMetadataSession";
import type { ProjectItemEditor } from "@/utils/event-bus/project-item-event-bus";

const editCommands = { getCardById, findOneArticle, getProjectItemById, updateProjectItemMetadata };
const databaseKey = (name: string) => name.replace(/\.db$/, "");

const useEdit = (
  projectItemId: number,
  onLoadError?: () => void,
  publisher?: ProjectItemEditor
) => {
  const database = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(editCommands, database);
  const projectItemEventBus = useCreation(
    () => publisher ?? defaultProjectItemEventBus.createEditor(),
    [publisher, projectItemId]
  );
  const box = useMemo(
    () => ({
      database,
      connectionId,
      commands,
      publisher: projectItemEventBus,
      model: new ProjectItemMetadataSession(projectItemId, commands.updateProjectItemMetadata),
    }),
    [database, connectionId, commands, projectItemId, projectItemEventBus]
  );
  const [view, setView] = useState<{
    model: ProjectItemMetadataSession;
    item: ProjectItem | null;
    error?: unknown;
  }>();
  const request = useRef(0);
  const cardEventBus = useCreation(() => defaultCardEventBus.createEditor(), []);
  const articleEventBus = useCreation(() => defaultArticleEventBus.createEditor(), []);
  const currentScope = (target: typeof box) =>
    databaseKey(useSettingStore.getState().setting.database.active) ===
      databaseKey(target.database) &&
    (!target.connectionId ||
      getDatabaseConnection(target.database)?.connectionId === target.connectionId);
  const saveBox = useMemoizedFn(async (target: typeof box) => {
    try {
      const saved = await target.model.save();
      if (!saved || !currentScope(target)) return;
      target.publisher.publishProjectItemEvent("project-item:updated", saved);
      if (saved.refType === "card" && saved.refId) {
        const card = await target.commands.getCardById(saved.refId);
        if (!currentScope(target)) return;
        cardEventBus.publishCardEvent("card:updated", card);
      }
      if (saved.refType === "article" && saved.refId) {
        const article = await target.commands.findOneArticle(saved.refId);
        if (!currentScope(target)) return;
        articleEventBus.publishArticleEvent("article:updated", article);
      }
      return saved;
    } catch (error) {
      if (currentScope(target)) throw error;
    }
  });
  useEffect(() => {
    const unsubscribe = box.model.subscribe(item => setView({ model: box.model, item }));
    setView({ model: box.model, item: box.model.current });
    return () => {
      request.current++;
      unsubscribe();
      void saveBox(box).catch(error => {
        if (currentScope(box)) console.error("保存项目元数据失败:", error);
      });
    };
  }, [box, saveBox, projectItemEventBus]);
  useDatabaseChangeEffect(() => {
    if (!projectItemId) return;
    const ticket = ++request.current;
    const revision = box.model.revision;
    void box.commands
      .getProjectItemById(projectItemId)
      .then(item => {
        if (request.current !== ticket || box.model.revision !== revision) return;
        if (!item) throw new Error("CONTENT_NOT_FOUND");
        box.model.receive(item);
      })
      .catch(error => {
        if (request.current !== ticket || box.model.revision !== revision) return;
        onLoadError?.();
        setView({ model: box.model, item: box.model.current, error });
      });
  }, [box, projectItemId]);
  const saveProjectItem = useMemoizedFn(async () => {
    if (useDraggingStore.getState().dragging) return;
    return saveBox(box);
  });
  const setProjectItem = useMemoizedFn((value: SetStateAction<ProjectItem | null>) =>
    box.model.setDraft(value)
  );
  const onProjectItemUpdated = useMemoizedFn((item: ProjectItem) => box.model.receive(item));
  const onInit = useMemoizedFn((editor: Editor, content: Descendant[]) => {
    if (editor && box.model.current)
      box.model.setDraft({ ...box.model.current, count: getContentLength(content) });
  });
  const onContentChange = useMemoizedFn((content: Descendant[]) => {
    const current = box.model.current;
    if (!current || current.content === content) return;
    box.model.setDraft({ ...current, content, count: getContentLength(content) });
  });
  const onTitleChange = useMemoizedFn((title: string) => {
    const current = box.model.current;
    if (current && current.title !== title)
      box.model.setDraft(
        produce(current, draft => {
          draft.title = title;
        })
      );
  });
  return {
    projectItem: view?.model === box.model ? view.item : box.model.current,
    loadError: view?.model === box.model ? view.error : undefined,
    saveProjectItem,
    onInit,
    onContentChange,
    onTitleChange,
    onProjectItemUpdated,
    setProjectItem,
  };
};
export default useEdit;
