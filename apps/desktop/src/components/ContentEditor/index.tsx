import { PluginRuntimeContext } from "@/app/plugins/context";
import {
  DecorationViewContext,
  textDecorationExtension,
  useTextDecorations,
} from "./TextDecorationExtension";
import { TextDecorationLayer } from "./TextDecorationLayer";
import {
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useContentLocation } from "./useContentLocation";
import { useDocTaskContentStatus } from "@/hooks/useDocTasks";
import { DocTaskReminderAccessContext } from "@/editor-extensions/doc-tasks/reminderMenu";
import { VideoRefHostContext } from "@/editor-extensions/video-ref/context";
import { DocTasksStatusBar } from "./DocTasksStatusBar";
import { useScopedEditMarks } from "./ScopedEditMarks";
import { SuggestionViewBar } from "./SuggestionViewBar";
import { useSuggestionFocus } from "@/components/ContentReview/actions";
import { createAgentCommentExtension, type AgentCommentTarget } from "./AgentCommentExtension";
import { createFlashcardCaptureExtension } from "./FlashcardCaptureExtension";
import { isMainWindow } from "@/utils/window-role";
import { Loading } from "@tau/ui";
import { Editor, type EditorKit, type EditorRef } from "@tau/editor";
import { ICheckListItemReminder } from "@tau/editor/extensions/list";
import { CheckListReminderTrailing } from "@/editor-extensions/doc-tasks/CheckListReminderTrailing";
import { useInlineSuggestionProvider } from "@/hooks/useInlineSuggestionProvider";
import { useCollaborationKit } from "@/hooks/useCollaborationKit";
import useCollaborationStore from "@/stores/useCollaborationStore";
import useContentDocument, { useTransientContentDocument } from "@/hooks/useContentDocument";
import useCollaborationPresence from "@/hooks/useCollaborationPresence";
import {
  bindActiveEditingSessionEditor,
  createActiveEditingSessionId,
  removeActiveEditingSession,
  setActiveEditingSessionFocus,
  updateActiveEditingSessionContent,
  updateActiveEditingSessionSelection,
  upsertActiveEditingSession,
} from "@/services/content-editing";
import type { EntityType } from "@/services/content-editing";
import type { ContentSessionTarget } from "@tau/collaboration";
import type { Descendant } from "slate";
import {
  measurePerf,
  measurePerfPhase,
  registerPerfEditor,
  reportPerfEvent,
} from "@/utils/perf-trace";
import { PageViewportContext } from "@/page/viewport";
import { useMemoizedFn } from "ahooks";

const commandContexts = new WeakMap<ReturnType<EditorRef["getEditor"]>, { contentId?: number }>();

function traceEditorCommands(editor: ReturnType<EditorRef["getEditor"]>, contentId?: number) {
  const existing = commandContexts.get(editor);
  if (existing) {
    existing.contentId = contentId;
    return;
  }
  if (!editor.commands) return;
  const context = { contentId };
  commandContexts.set(editor, context);
  const execute = editor.commands.execute;
  editor.commands.execute = (id, ...args) =>
    measurePerf(`editor.command:${id}`, () => execute(id, ...args), context);
}

type ContentEditorProps = ComponentProps<typeof Editor> & {
  at?: string;
  contentId?: number;
  contracts?: import("@tau/db-schema/content-contracts").ContentContractDictionary;
  source?: Omit<ContentSessionTarget, "contentId">;
  onLoadError?: (error: string) => void;
  /** 当前正文重新绑定且编辑器挂载后通知，隐藏前的旧订阅不算就绪。 */
  onReady?: (editor: ReturnType<EditorRef["getEditor"]>) => void;
  /** 声明编辑目标身份后，可写实例会注册为 AI 可感知的「当前编辑上下文」（选区/光标/内容） */
  editingContext?: { entityType: EntityType; entityId?: number | string };
  locationRequestId?: string;
};

/** 内容快照重建要全量序列化 markdown，防抖到输入停顿后执行 */
const EDITING_SESSION_SNAPSHOT_DEBOUNCE_MS = 500;

function ContentLocation({
  editor,
  contentId,
  at,
  requestId,
}: {
  editor: ReturnType<EditorRef["getEditor"]> | null;
  contentId?: number;
  at: string;
  requestId?: string;
}) {
  useContentLocation(editor, contentId, at, requestId);
  return null;
}

const containsContract = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    node => "tauContract" in node || ("children" in node && containsContract(node.children))
  );

function VideoRefHostProvider({
  contentId,
  children,
}: {
  contentId: number | undefined;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ contentId }), [contentId]);
  return <VideoRefHostContext.Provider value={value}>{children}</VideoRefHostContext.Provider>;
}

function ReminderAccessProvider({
  contentId,
  children,
}: {
  contentId: number;
  children: ReactNode;
}) {
  const { data, refetch } = useDocTaskContentStatus(contentId);
  const value = useMemo(
    () => ({
      access: data,
      refresh: async () => (await refetch({ throwOnError: true })).data,
    }),
    [data, refetch]
  );
  return (
    <DocTaskReminderAccessContext.Provider value={value}>
      {children}
    </DocTaskReminderAccessContext.Provider>
  );
}

const reminderKitCache = new WeakMap<EditorKit, EditorKit>();
function withDocTaskReminderService(kit: EditorKit): EditorKit {
  const cached = reminderKitCache.get(kit);
  if (cached) return cached;
  const extended = kit.extend({
    services: [
      register =>
        register(ICheckListItemReminder, {
          renderTrailing: props => <CheckListReminderTrailing {...props} />,
        }),
    ],
  });
  reminderKitCache.set(kit, extended);
  return extended;
}

const ContentEditor = forwardRef<EditorRef, ContentEditorProps>(
  (
    {
      contentId,
      contracts,
      source,
      onLoadError,
      onReady,
      editingContext,
      at,
      locationRequestId,
      ...props
    },
    ref
  ) => {
    const pageViewport = useContext(PageViewportContext);
    const perfEditor = useRef<ReturnType<typeof registerPerfEditor> | undefined>(undefined);
    useEffect(() => {
      const registration = registerPerfEditor(contentId);
      perfEditor.current = registration;
      return () => {
        registration.dispose();
        perfEditor.current = undefined;
      };
    }, [contentId]);
    const [locationEditor, setLocationEditor] = useState<{
      editor: ReturnType<EditorRef["getEditor"]>;
      contentId?: number;
    } | null>(null);
    const onInitRef = useRef(props.onInit);
    onInitRef.current = props.onInit;
    const atRef = useRef(at);
    atRef.current = at;
    const initializedEditor = useRef<typeof locationEditor>(null);
    const handleInit = useCallback(
      (editor: ReturnType<EditorRef["getEditor"]>, content: Descendant[]) => {
        traceEditorCommands(editor, contentId);
        reportPerfEvent({
          kind: "stage",
          label: "editor.ready",
          context: { contentId },
          values: { inputCount: content.length },
        });
        initializedEditor.current = { editor, contentId };
        perfEditor.current?.size(content.length);
        if (atRef.current)
          setLocationEditor(previous =>
            previous?.editor === editor && previous.contentId === contentId
              ? previous
              : { editor, contentId }
          );
        onInitRef.current?.(editor, content);
      },
      [contentId]
    );
    useEffect(() => {
      if (at) setLocationEditor(initializedEditor.current);
    }, [at]);
    const sessions = useCollaborationStore(state => state.sessions);
    const readonly = props.readonly ?? true;
    const {
      document: storedDocument,
      binding,
      article,
      error: storedError,
      sessionError,
      frozen,
      swapping,
    } = useContentDocument(contentId, source, {
      kit: props.kit,
      extensions: props.extensions,
      writable: !readonly,
    });
    const session = sessions.find(item => item.id === binding?.doc.guid);
    const callback = useRef(props.onChange);
    const editorRef = useRef<EditorRef | null>(null);
    const editMarks = useScopedEditMarks(
      contentId,
      binding?.doc,
      binding?.awareness,
      article,
      () => editorRef.current?.getEditor() ?? initializedEditor.current?.editor,
      props.decorate,
      props.leafWrapper
    );
    callback.current = props.onChange;
    const forwardedRef = useRef(ref);
    forwardedRef.current = ref;
    // 回调 ref 必须稳定：Editor 的 useImperativeHandle 以 ref 为依赖，换身份时会先置空再挂回，
    // 期间编辑器内部的 layout effect（如 decorate 变化后的装饰重算）经外部 ref 读到的是 null
    const setEditorRef = useCallback((value: EditorRef | null) => {
      editorRef.current = value;
      const target = forwardedRef.current;
      if (typeof target === "function") target(value);
      else if (target) target.current = value;
    }, []);
    const presence = useCollaborationPresence(binding, readonly || frozen);
    // 场景 kit 要经协作派生（共享模式下资源与音视频服务被覆盖），不能让 props.kit 直接覆盖
    const baseKit = useCollaborationKit(binding, props.kit);
    const reminderSourceType = editingContext?.entityType ?? source?.sourceType;
    const supportsDocTaskReminders = Boolean(
      contentId &&
      (reminderSourceType === "card" ||
        reminderSourceType === "article" ||
        reminderSourceType === "project-item" ||
        reminderSourceType === "diary-moment")
    );
    const kit = useMemo(
      () => (supportsDocTaskReminders ? withDocTaskReminderService(baseKit) : baseKit),
      [baseKit, supportsDocTaskReminders]
    );
    const hasContracts =
      !contentId && (contracts !== undefined || containsContract(props.initValue ?? []));
    const transient = useTransientContentDocument(
      hasContracts ? props.initValue : undefined,
      contracts,
      kit,
      readonly,
      props.onChange
    );
    const document = storedDocument ?? transient.document;
    const error = storedError ?? transient.error;
    const editorReadonly =
      readonly || frozen || swapping || Boolean(session && session.status !== "active");

    const inlineSuggestions = useInlineSuggestionProvider(
      Boolean(contentId && binding && document && !editorReadonly),
      binding?.mode !== "local"
    );

    // AI 编辑上下文（active-editor-session）注册：非只读 + 声明身份才登记
    const { entityType, entityId } = editingContext ?? {};
    const canRegisterEditing = Boolean(!readonly && contentId && entityType && entityId);

    // 划词「交给 Agent」/ 制卡：可写的卡片 / 文章 / 项目文档 / 音视频笔记，且对话在本窗口（主窗口）
    const commentTarget = useMemo<AgentCommentTarget | undefined>(
      () =>
        canRegisterEditing &&
        isMainWindow() &&
        contentId &&
        typeof entityId === "number" &&
        (entityType === "card" ||
          entityType === "article" ||
          entityType === "project-item" ||
          entityType === "video-note-item" ||
          entityType === "audio-note-item")
          ? { contentId, entityType, entityId }
          : undefined,
      [canRegisterEditing, contentId, entityType, entityId]
    );
    const runtime = useContext(PluginRuntimeContext);
    const decorationSourceType = entityType ?? source?.sourceType;
    const decorationSourceId = entityId ?? source?.sourceId;
    const decorationSource = useMemo(() => {
      if (!isMainWindow() || !contentId || !decorationSourceId) return undefined;
      const kind = decorationSourceType === "project-item" ? "document" : decorationSourceType;
      if (kind !== "card" && kind !== "article" && kind !== "document") return undefined;
      return Object.freeze({ kind, id: String(decorationSourceId) });
    }, [contentId, decorationSourceType, decorationSourceId]);
    const decorations = useTextDecorations(
      decorationSource ? runtime?.textDecorations : undefined,
      decorationSource,
      editMarks.decorate,
      props.renderTopLevelBlock
    );
    const hostExtensions = props.extensions;
    const editorExtensions = useMemo(() => {
      if (!commentTarget && !decorationSource) return hostExtensions;
      const extensions = [...(hostExtensions ?? [])];
      if (commentTarget) {
        extensions.push(createAgentCommentExtension(commentTarget));
        extensions.push(createFlashcardCaptureExtension(commentTarget));
      }
      if (decorationSource) extensions.push(textDecorationExtension);
      return extensions;
    }, [commentTarget, hostExtensions, decorationSource]);
    const editingSessionRef = useRef<string | null>(null);
    const contentRef = useRef<Descendant[] | null>(null);
    const snapshotTimerRef = useRef<number | undefined>(undefined);

    const trackEditingContent = (content: Descendant[]) => {
      contentRef.current = content;
      const sessionId = editingSessionRef.current;
      if (!sessionId) return;
      window.clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = window.setTimeout(() => {
        if (editingSessionRef.current && contentRef.current) {
          updateActiveEditingSessionContent(editingSessionRef.current, contentRef.current);
        }
      }, EDITING_SESSION_SNAPSHOT_DEBOUNCE_MS);
    };

    useEffect(() => {
      const loadError = sessionError || (!document && error);
      if (loadError) onLoadError?.(loadError);
    }, [sessionError, error, document, onLoadError]);

    useEffect(() => {
      if (!document || swapping || frozen || binding?.doc.isDestroyed) return;
      const editor = editorRef.current?.getEditor();
      if (editor && (!contentId || binding)) onReady?.(editor);
    }, [document, binding, contentId, swapping, frozen, onReady]);

    useEffect(() => {
      if (binding && article && editorRef.current) {
        perfEditor.current?.size(article.content.length);
        trackEditingContent(article.content as Descendant[]);
        const editor = editorRef.current.getEditor();
        measurePerfPhase(
          "editor.notify",
          () => callback.current?.(article.content as Descendant[], editor),
          article.content.length,
          { contentId }
        );
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [binding?.doc, article?.content]);

    useEffect(() => {
      if (!canRegisterEditing || !contentId || !entityType || !entityId) return;
      const sessionId = createActiveEditingSessionId();
      editingSessionRef.current = sessionId;
      upsertActiveEditingSession({
        sessionId,
        contentId,
        entityType,
        entityId,
        content: contentRef.current ?? [],
      });
      return () => {
        window.clearTimeout(snapshotTimerRef.current);
        removeActiveEditingSession(sessionId);
        editingSessionRef.current = null;
      };
    }, [canRegisterEditing, contentId, entityType, entityId]);

    const handleSelectionChange = useMemoizedFn(() => {
      props.onSelectionChange?.();
      if (!editingSessionRef.current) return;
      updateActiveEditingSessionSelection(
        editingSessionRef.current,
        editorRef.current?.getEditor().selection ?? null
      );
    });
    const handleFocus = useMemoizedFn(() => {
      perfEditor.current?.focus(true);
      presence.onFocus();
      props.onFocus?.();
      if (!editingSessionRef.current) return;
      setActiveEditingSessionFocus(editingSessionRef.current, true);
      bindActiveEditingSessionEditor(
        editingSessionRef.current,
        editorReadonly ? null : (editorRef.current?.getEditor() ?? null)
      );
      updateActiveEditingSessionSelection(
        editingSessionRef.current,
        editorRef.current?.getEditor().selection ?? null
      );
    });
    const handleBlur = useMemoizedFn(() => {
      perfEditor.current?.focus(false);
      presence.onBlur();
      props.onBlur?.();
      if (editingSessionRef.current) {
        setActiveEditingSessionFocus(editingSessionRef.current, false);
      }
    });

    if ((contentId || hasContracts) && !document) {
      return sessionError || error ? (
        <div role="status" className="text-ink-3 flex min-h-40 items-center justify-center">
          {sessionError || error}
        </div>
      ) : (
        <Loading minHeight={160} />
      );
    }
    const activeSuggestionView = editMarks.activeView;
    const view = (
      <DecorationViewContext.Provider value={decorations.view}>
        {at && !pageViewport?.hasPosition && !swapping && !frozen && (
          <ContentLocation
            at={at}
            requestId={locationRequestId}
            contentId={contentId}
            editor={
              locationEditor?.contentId === contentId ? (locationEditor?.editor ?? null) : null
            }
          />
        )}
        {activeSuggestionView && (
          <SuggestionViewBar
            view={activeSuggestionView}
            onExit={() => useSuggestionFocus.getState().clear(activeSuggestionView.id)}
          />
        )}
        {error && (
          <div role="alert" style={{ color: "#dc2626", fontSize: 12 }}>
            {error}
          </div>
        )}
        <Editor
          {...props}
          initValue={document ? undefined : props.initValue}
          extensions={editorExtensions}
          decorate={decorations.decorate}
          renderTopLevelBlock={decorations.renderTopLevelBlock}
          leafWrapper={editMarks.leafWrapper}
          kit={kit}
          inlineSuggestions={inlineSuggestions}
          onInit={handleInit}
          ref={setEditorRef}
          document={document}
          readonly={editorReadonly}
          onChange={
            document
              ? undefined
              : (value, editor) => {
                  trackEditingContent(value);
                  props.onChange?.(value, editor);
                }
          }
          onSelectionChange={handleSelectionChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
        />
        {/* 只给声明了编辑身份的正文（卡片 / 文章 / 项目文档 / 日记）；预览、描述等场景不出现 */}
        {canRegisterEditing && <DocTasksStatusBar contentId={contentId} />}
        {decorations.view && (
          <TextDecorationLayer
            view={decorations.view}
            allowPreview={!binding || binding.mode === "local" || binding.role === "owner"}
          />
        )}
      </DecorationViewContext.Provider>
    );
    const hosted = <VideoRefHostProvider contentId={contentId}>{view}</VideoRefHostProvider>;
    return supportsDocTaskReminders && contentId ? (
      <ReminderAccessProvider contentId={contentId}>{hosted}</ReminderAccessProvider>
    ) : (
      hosted
    );
  }
);

ContentEditor.displayName = "ContentEditor";
export default ContentEditor;
