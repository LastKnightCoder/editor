import { formatRecentDateTime } from "@/features/shared/list/format";
import { useProjectsI18n } from "@/features/projects/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useMemo, useState } from "react";
import { Descendant, Range, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import { useCreation, useMemoizedFn, useRafInterval } from "ahooks";
import { cn, IconButton, toast, useEdgeFade } from "@tau/ui";
import { useProjectContext } from "../ProjectContext";
import useEdit from "./useEdit";
import { defaultProjectItemEventBus } from "@/utils";
import { EditorRef } from "@tau/editor";
import Editor from "@/components/ContentEditor";
import { EditorBottomSpace } from "@/components/EditorBottomSpace";
import { HistoryPanel, composeEditorMarks, useContentHistory } from "@/components/ContentHistory";
import { History as HistoryIcon } from "lucide-react";
import AddTag from "@/components/AddTag";
import { useProjectTree } from "../ProjectList/useProjectTreeData";
import ContentCollaborationControl, {
  type ContentCollaborationControlHandle,
} from "@/components/ContentCollaborationControl";
import { EditTextHandle } from "@tau/ui";
import EditText from "@/components/CollaborativeTitle";
import { ErrorBoundary } from "@tau/ui";
import {
  ContentOutline,
  ContentOutlineRail,
  extractContentHeaders,
  resolveEditorHeaderAnchor,
  type OutlineHeader,
} from "@/components/ContentOutline";
import { EditCardContext } from "@/context.ts";
import ImmersiveEditorMode, {
  type ImmersiveEditorExitPayload,
} from "@/components/ImmersiveEditorMode";

import { createProjectCardListExtension } from "@/editor-extensions";
import { ContextBadge } from "@/features/context/components/ContextBadge";
import { useInsightsView } from "@/features/insights/useInsightsView";
import { ComposeBoard } from "@/features/compose/components/ComposeBoard";
import { ComposeLayout } from "@/features/compose/components/ComposeLayout";
import { ComposeBoardEntry } from "@/features/compose/components/ComposeBoardEntry";
import { ComposeModeToggle } from "@/features/compose/components/ComposeModeToggle";
import { useComposeInsightOptions, useComposeInsightSync } from "@/features/compose/insights";
import { ComposeSessionContext, createComposeSession } from "@/features/compose/session";
import { useComposeWriting } from "@/features/compose/useComposeWriting";
import { getEditorText } from "@/utils/editor";
import { usePage, usePageParams } from "@/page/PageProvider";
import { PluginEntityPanels } from "@/app/plugins/entity-panels";
import { projectItemActionTarget } from "../ProjectList/ProjectItem/projectItemMoreMenuItems";
import { usePageMarginOutlineFits } from "@/hooks/usePageMargin";
import { useContentViewport } from "@/hooks/useContentViewport";
import { SYMMETRIC_PAGE_GRID_STYLE } from "@/utils/pageMargin";
import {
  PublicShareMark,
  usePublicShareDialog,
} from "@/features/public-share/views/PublicShareEntry";

const cloneRange = (selection: Range | null): Range | null => {
  if (!selection) return null;
  return {
    anchor: {
      path: [...selection.anchor.path],
      offset: selection.anchor.offset,
    },
    focus: {
      path: [...selection.focus.path],
      offset: selection.focus.offset,
    },
  };
};

const PROJECT_CARD_CONTEXT = { cardId: -1 };

const EditProjectItem = (props: { projectItemId: number }) => {
  const { projectItemId } = props;
  const { navigator } = usePage();
  const locationParams = usePageParams<{ itemId?: number; at?: string; layout?: string }>();
  const composing = locationParams.layout === "compose";
  const editorRef = useRef<EditorRef>(null);
  const collaborationRef = useRef<ContentCollaborationControlHandle>(null);
  const { t, locale } = useProjectsI18n();
  const { projectId, documentAction, clearDocumentAction } = useProjectContext();
  const { loadTagSuggestions } = useProjectTree();
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const viewport = useContentViewport(scrollEl, `project-item:${projectItemId}`);
  useEdgeFade(scrollEl);
  const outlineFits = usePageMarginOutlineFits(scrollEl);
  const [outlineScrollEl, setOutlineScrollEl] = useState<HTMLDivElement | null>(null);
  useEdgeFade(outlineScrollEl);
  const [outlineMaxHeight, setOutlineMaxHeight] = useState<number>();
  useLayoutEffect(() => {
    if (!scrollEl) return;
    const updateHeight = () => setOutlineMaxHeight(Math.max(0, scrollEl.clientHeight - 40));
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);
  const immersiveEntrySelectionRef = useRef<Range | null>(null);
  const pendingSelectionRef = useRef<Range | null>(null);
  const titleRef = useRef<EditTextHandle>(null);
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [editorRemountKey, setEditorRemountKey] = useState(0);
  const projectItemEventBus = useCreation(
    () => defaultProjectItemEventBus.createEditor(),
    [projectItemId]
  );

  const borderClass = "border-line-1";

  const {
    projectItem,
    onInit,
    onTitleChange,
    onContentChange: onContentChangeFromEditProjectItem,
    saveProjectItem,
    setProjectItem,
    onProjectItemUpdated,
    loadError,
  } = useEdit(projectItemId, viewport.onLoadError, projectItemEventBus);

  const editorExtensions = useMemo(() => {
    return [createProjectCardListExtension(projectItemId)];
  }, [projectItemId]);

  const extensions = editorExtensions;
  const getEditor = useCallback(() => editorRef.current?.getEditor(), []);
  /* 编辑历史页边注：与正文同纸的右栏（项目页纸面在 ProjectView，容器用本视图根） */
  const rootViewRef = useRef<HTMLDivElement>(null);
  const history = useContentHistory({
    contentId: projectItem?.contentId,
    getEditor,
  });
  /* 创作模式（KL-070）：白板与正文两栏共享的会话 */
  const [composeSession] = useState(() => createComposeSession(getEditor));
  /* AI 洞见：元信息行入口 + 正文上方报告 + 就地标记（KL-058）；创作模式下白板资料进候选 */
  const insights = useInsightsView({
    ref: { kind: "project-item", id: projectItem?.id ?? 0 },
    contentId: projectItem?.contentId ?? 0,
    getEditor,
    ...useComposeInsightOptions(composeSession, composing),
  });
  useComposeInsightSync(composeSession, composing, insights);
  useComposeWriting(composeSession, { active: composing, content: projectItem?.content });
  const { open: openPublicShare, dialog: publicShareDialog } =
    usePublicShareDialog(saveProjectItem);
  useRafInterval(async () => {
    await saveProjectItem();
  }, 1000);

  const onContentChange = useMemoizedFn((content: Descendant[]) => {
    onContentChangeFromEditProjectItem(content);
  });

  const handleImmersiveExit = useMemoizedFn((payload?: ImmersiveEditorExitPayload) => {
    pendingSelectionRef.current = payload?.selection ?? null;
    setImmersiveMode(false);
    setEditorRemountKey(current => current + 1);
  });

  useEffect(() => {
    if (immersiveMode || !pendingSelectionRef.current) return;

    const timer = window.setTimeout(() => {
      const editor = editorRef.current?.getEditor();
      const selection = pendingSelectionRef.current;
      if (!editor || !selection) return;

      try {
        Transforms.select(editor, selection);
        ReactEditor.focus(editor);
        pendingSelectionRef.current = null;
      } catch (error) {
        console.warn("恢复沉浸模式焦点失败:", error);
      }
    }, 0);

    return () => window.clearTimeout(timer);
  }, [editorRemountKey, immersiveMode]);

  const handleEnterImmersiveMode = useMemoizedFn(() => {
    immersiveEntrySelectionRef.current = cloneRange(
      editorRef.current?.getEditor().selection ?? null
    );
    setImmersiveMode(true);
  });

  useEffect(() => {
    if (!projectItem || documentAction?.itemId !== projectItemId) return;
    if (documentAction.type === "immersive") handleEnterImmersiveMode();
    else if (documentAction.type === "public-share")
      openPublicShare({ kind: "project-item", id: projectItemId });
    else collaborationRef.current?.open();
    clearDocumentAction?.();
  }, [
    documentAction,
    projectItem,
    projectItemId,
    clearDocumentAction,
    handleEnterImmersiveMode,
    openPublicShare,
  ]);

  const headers = useMemo(
    () => extractContentHeaders(projectItem?.content),
    [projectItem?.content]
  );
  const resolveAnchor = useCallback((_header: OutlineHeader, index: number) => {
    return resolveEditorHeaderAnchor(editorRef.current?.getEditor(), index);
  }, []);

  const onPressEnter = useMemoizedFn(async () => {
    titleRef.current?.blur();
    editorRef.current?.focus();
    await saveProjectItem();
  });

  useEffect(() => {
    const unsubscribe = projectItemEventBus.subscribeToProjectItemWithId(
      "project-item:updated",
      projectItemId,
      data => {
        const visibleTitle = onProjectItemUpdated(data.projectItem);
        if (!projectItem) return;
        if (visibleTitle !== undefined && visibleTitle !== projectItem.title) {
          titleRef.current?.setValue(visibleTitle);
        }
      }
    );

    return () => {
      unsubscribe();
    };
  }, [projectItemId, projectItemEventBus, onProjectItemUpdated, projectItem]);

  if (loadError) throw loadError;
  if (!projectItem) return null;

  const showInlineOutline = !composing && headers.length > 0 && outlineFits;
  const showOutlineRail = !composing && headers.length > 0 && !outlineFits;

  const setComposing = (next: boolean) =>
    navigator.push("project-detail", {
      id: projectId,
      itemId: projectItemId,
      ...(next ? { layout: "compose" } : {}),
    });
  /* 意图卡预填：标题 + 正文开头 */
  const initialIntent = [projectItem.title, getEditorText(projectItem.content, 120)]
    .filter(Boolean)
    .join("：");

  return (
    // py-4：滚动视口与纸面上下缘留出圆角半径的间距，正文滚动时在视口边缘渐隐，不贴卡片边缘裁切
    <ComposeSessionContext.Provider value={composeSession}>
      <div ref={rootViewRef} className="relative flex h-full py-4 pr-4">
        <div className="flex min-h-0 min-w-0 flex-1">
          {/* 创作模式：左白板右正文；正文栏子树在开关两态间保持不变，编辑器不重挂 */}
          <ComposeLayout
            active={composing}
            board={
              <ComposeBoard
                contentId={projectItem.contentId}
                hostRef={{ kind: "project-item", id: projectItem.id }}
                initialIntent={initialIntent}
              />
            }
          >
            <div
              ref={setScrollEl}
              className="edge-fade-scroll tau-sheet-scroll @container/editor min-h-0 flex-1 overflow-y-auto [--edge-fade-bottom-size:24px] [--edge-fade-top-size:24px]"
            >
              {showOutlineRail && (
                <ContentOutlineRail
                  headers={headers}
                  scrollEl={scrollEl}
                  resolveAnchor={resolveAnchor}
                  top={20}
                />
              )}
              <div className="grid items-start pt-5" style={SYMMETRIC_PAGE_GRID_STYLE}>
                <article className="col-start-2 min-w-0">
                  <header className="min-w-0">
                    <div className={`mb-5 border-b ${borderClass} pb-2.5 text-[2.2em] font-bold`}>
                      <EditText
                        contentId={projectItem.contentId}
                        source={{
                          sourceType: "project-item",
                          sourceId: projectItem.id,
                          sourceTitle: projectItem.title,
                        }}
                        key={projectItem.id}
                        ref={titleRef}
                        defaultValue={projectItem.title}
                        onChange={onTitleChange}
                        contentEditable={true}
                        onPressEnter={onPressEnter}
                      />
                    </div>
                    <div className="mb-6 flex flex-wrap items-center gap-2.5">
                      <div className="basis-min flex min-w-0 grow flex-wrap gap-2.5 text-[0.9em] opacity-80">
                        <div className="whitespace-nowrap">
                          {t("meta.created", {
                            date: formatRecentDateTime(
                              projectItem.createTime,
                              locale,
                              (day, time) => t("meta.relativeTime", { day, time })
                            ),
                          })}
                        </div>
                        <div className="whitespace-nowrap">
                          {t("meta.updated", {
                            date: formatRecentDateTime(
                              projectItem.updateTime,
                              locale,
                              (day, time) => t("meta.relativeTime", { day, time })
                            ),
                          })}
                        </div>
                        <PublicShareMark
                          target={{ kind: "project-item", id: projectItem.id }}
                          onOpen={() =>
                            openPublicShare({ kind: "project-item", id: projectItem.id })
                          }
                        />
                        {/* 字数属于文档本身，随信息行走（项目详情不设底部状态栏） */}
                        <div className="whitespace-nowrap tabular-nums">
                          {t("meta.words", {
                            count: projectItem.count,
                            amount: projectItem.count.toLocaleString(locale),
                          })}
                        </div>
                      </div>
                      <ContextBadge
                        entity={{ kind: "project-item", id: projectItem.id }}
                        extra={
                          composing
                            ? undefined
                            : close => (
                                <ComposeBoardEntry
                                  contentId={projectItem.contentId}
                                  onOpen={() => {
                                    close();
                                    setComposing(true);
                                  }}
                                />
                              )
                        }
                      />
                      {insights.button}
                      <ComposeModeToggle active={composing} onChange={setComposing} />
                      {/* 协作：已共享时常驻成员条（点开成员 Popover）；未共享不占位，由列表菜单「发起协作」打开对话框 */}
                      <span className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
                        <IconButton
                          title={t("history")}
                          aria-label={t("history")}
                          aria-pressed={history.isOpen}
                          className={cn(
                            "size-[30px]",
                            history.isOpen && "bg-accent-soft text-accent-text"
                          )}
                          onClick={history.toggle}
                        >
                          <HistoryIcon className="size-4" />
                        </IconButton>
                        <ContentCollaborationControl
                          ref={collaborationRef}
                          hideTrigger
                          presence
                          contentId={projectItem.contentId}
                          source={{
                            sourceType: "project-item",
                            sourceId: projectItem.id,
                            sourceTitle: projectItem.title,
                          }}
                        />
                      </span>
                    </div>
                    {insights.report && <div className="-mt-2 mb-6">{insights.report}</div>}
                    <PluginEntityPanels
                      target={projectItemActionTarget(projectItem)}
                      className="mb-6"
                    />
                  </header>
                  <EditCardContext.Provider value={PROJECT_CARD_CONTEXT}>
                    {insights.frame(
                      <ErrorBoundary>
                        <Editor
                          contentId={projectItem?.contentId}
                          key={`${projectItem.id}-${editorRemountKey}`}
                          ref={editorRef}
                          at={
                            locationParams.itemId === projectItemId ? locationParams.at : undefined
                          }
                          initValue={projectItem.content}
                          onInit={onInit}
                          onReady={viewport.onReady}
                          onLoadError={viewport.onLoadError}
                          onChange={onContentChange}
                          readonly={false}
                          editingContext={{ entityType: "project-item", entityId: projectItem.id }}
                          extensions={extensions}
                          {...composeEditorMarks(insights.editorProps, history.editorProps)}
                        />
                      </ErrorBoundary>
                    )}
                  </EditCardContext.Provider>
                  <AddTag
                    divided
                    loadSuggestions={async () => {
                      try {
                        await saveProjectItem();
                        return await loadTagSuggestions();
                      } catch (error) {
                        console.error("读取项目标签失败:", error);
                        toast.error(t("tagFilter.loadFailed"));
                        throw error;
                      }
                    }}
                    tags={projectItem.tags ?? []}
                    addTag={tag =>
                      setProjectItem(current =>
                        current
                          ? {
                              ...current,
                              tags: [...new Set([...(current.tags ?? []), tag])],
                            }
                          : current
                      )
                    }
                    removeTag={tag =>
                      setProjectItem(current =>
                        current
                          ? {
                              ...current,
                              tags: (current.tags ?? []).filter(value => value !== tag),
                            }
                          : current
                      )
                    }
                    editTag={(before, after) =>
                      setProjectItem(current =>
                        current
                          ? {
                              ...current,
                              tags: [
                                ...new Set(
                                  (current.tags ?? []).map(value =>
                                    value === before ? after : value
                                  )
                                ),
                              ],
                            }
                          : current
                      )
                    }
                    onReorder={tags =>
                      setProjectItem(current => (current ? { ...current, tags } : current))
                    }
                  />
                  <EditorBottomSpace editorRef={editorRef} />
                </article>
                {showInlineOutline && (
                  <div
                    ref={setOutlineScrollEl}
                    className="edge-fade-scroll sticky top-5 col-start-3 min-w-0 overflow-y-auto overscroll-y-contain pr-4 pl-6"
                    style={{ maxHeight: outlineMaxHeight }}
                  >
                    <ContentOutline
                      headers={headers}
                      scrollEl={scrollEl}
                      resolveAnchor={resolveAnchor}
                      className="w-full max-w-[240px]"
                    />
                  </div>
                )}
              </div>
            </div>
          </ComposeLayout>
        </div>
        {history.isOpen && <HistoryPanel history={history} containerRef={rootViewRef} />}

        {publicShareDialog}

        {/* 沉浸模式 */}
        {immersiveMode && (
          <ImmersiveEditorMode
            contentId={projectItem?.contentId}
            initValue={projectItem.content}
            initialSelection={immersiveEntrySelectionRef.current}
            onChange={onContentChange}
            onInit={onInit}
            onExit={handleImmersiveExit}
            extensions={extensions}
          />
        )}
      </div>
    </ComposeSessionContext.Provider>
  );
};

export default EditProjectItem;
