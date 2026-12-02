import { useEffect, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { Descendant, Editor } from "slate";
import { produce } from "immer";

import { getContentLength } from "@/utils";
import { IArticle } from "@/types";
import { DEFAULT_ARTICLE_CONTENT } from "@/constants";
import { updateArticle } from "@/commands";
import { articleCommands } from "@/commands/contracts/article";
import { patchScopedArticle } from "@/commands/article";
import useSettingStore from "@/stores/useSettingStore";
import { useDatabaseConnectionId } from "./useDatabaseCommands";
import { useDatabaseQuery } from "./useDatabaseQuery";

const useEditArticle = (articleId?: number, onLoadError?: () => void) => {
  const [readonly, setReadonly] = useState(false);
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const loaded = useRef<string | undefined>(undefined);
  const scope = `${databaseName}:${connectionId}:${articleId}`;
  const query = useDatabaseQuery(
    articleCommands,
    { databaseName, connectionId },
    {
      queryKey: ["articles", "detail", databaseName, connectionId, articleId],
      queryFn: commands => commands.getById.call(articleId ?? 0),
      enabled: Boolean(articleId && databaseName),
    }
  );
  const initLoading = Boolean(articleId) && query.isPending;
  const loadError = query.error;
  const [initValue, setInitValue] = useState<Descendant[]>(DEFAULT_ARTICLE_CONTENT);
  const [editingArticle, setEditingArticle] = useState<IArticle | undefined>(undefined);

  const prevArticle = useRef<IArticle | undefined>(undefined);

  useEffect(() => {
    const article = query.data;
    if (!article || article.id !== articleId) return;
    const previous = prevArticle.current;
    const fresh = loaded.current !== scope || !previous;
    if (fresh) setInitValue(article.content);
    setEditingArticle(current => {
      if (fresh || !current || current.id !== article.id || !previous) return article;
      const merged = { ...article, content: current.content, count: current.count };
      for (const key of [
        "title",
        "tags",
        "isTop",
        "isDelete",
        "bannerBg",
        "bannerPosition",
        "author",
        "links",
      ] as const)
        if (JSON.stringify(current[key]) !== JSON.stringify(previous[key]))
          Object.assign(merged, { [key]: current[key] });
      return merged;
    });
    prevArticle.current = article;
    loaded.current = scope;
  }, [query.data, articleId, scope]);
  useEffect(() => {
    if (query.error) onLoadError?.();
  }, [query.error, onLoadError]);

  const onInit = useMemoizedFn((editor: Editor, content: Descendant[]) => {
    if (!editor || !editingArticle) return;
    const wordsCount = getContentLength(content);
    const newEditingArticle = produce(editingArticle, draft => {
      draft.count = wordsCount;
    });
    setEditingArticle(newEditingArticle);
  });

  const onContentChange = useMemoizedFn((content: Descendant[]) => {
    if (!editingArticle) return;
    const wordsCount = getContentLength(content);
    const newEditingArticle = produce(editingArticle, draft => {
      draft.content = content;
      draft.count = wordsCount;
    });
    setEditingArticle(newEditingArticle);
  });

  const onTitleChange = useMemoizedFn((title: string) => {
    if (!editingArticle) return;
    const newEditingArticle = produce(editingArticle, draft => {
      draft.title = title;
    });
    setEditingArticle(newEditingArticle);
  });

  const onAddTag = useMemoizedFn((tag: string) => {
    if (!editingArticle || editingArticle.tags.includes(tag)) return;
    const newEditingArticle = produce(editingArticle, draft => {
      draft.tags.push(tag);
    });
    setEditingArticle(newEditingArticle);
  });

  const onDeleteTag = useMemoizedFn((tag: string) => {
    if (!editingArticle) return;
    const newEditingArticle = produce(editingArticle, draft => {
      draft.tags = draft.tags.filter(t => t !== tag);
    });
    setEditingArticle(newEditingArticle);
  });

  const onTagsChange = useMemoizedFn((tags: string[]) => {
    if (!editingArticle) return;
    const newEditingArticle = produce(editingArticle, draft => {
      draft.tags = tags;
    });
    setEditingArticle(newEditingArticle);
  });

  const saveArticle = useMemoizedFn(async () => {
    if (!editingArticle) return null;
    const changed =
      JSON.stringify({
        ...editingArticle,
        content: undefined,
        count: undefined,
      }) !==
      JSON.stringify({
        ...prevArticle.current,
        content: undefined,
        count: undefined,
      });
    if (!changed) return null;
    const titleChanged = editingArticle.title !== prevArticle.current?.title;
    const updatedTitle = titleChanged
      ? await patchScopedArticle(databaseName, editingArticle.id, {
          title: editingArticle.title,
          expectedTitle: prevArticle.current?.title,
        })
      : undefined;
    const newEditingArticle = await updateArticle({
      ...editingArticle,
      title: updatedTitle?.title ?? editingArticle.title,
    });
    prevArticle.current = newEditingArticle;
    return newEditingArticle;
  });

  const toggleIsTop = useMemoizedFn(() => {
    if (!editingArticle) return;
    const newEditingArticle = produce(editingArticle, draft => {
      draft.isTop = !editingArticle.isTop;
    });
    setEditingArticle(newEditingArticle);
  });

  const toggleReadOnly = useMemoizedFn(() => {
    setReadonly(prev => !prev);
  });

  const clear = useMemoizedFn(() => {
    setInitValue(DEFAULT_ARTICLE_CONTENT);
    setEditingArticle(undefined);
    prevArticle.current = undefined;
  });

  return {
    readonly,
    initValue,
    initLoading,
    loadError,
    editingArticle,
    onInit,
    onContentChange,
    onTitleChange,
    onAddTag,
    onDeleteTag,
    onTagsChange,
    saveArticle,
    toggleIsTop,
    toggleReadOnly,
    clear,
    setEditingArticle,
  };
};

export default useEditArticle;
