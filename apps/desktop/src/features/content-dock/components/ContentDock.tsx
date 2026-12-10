/**
 * 右栏正文：卡片、文章、项目文档、日记共用一套壳，读写经 editor-window 的 DocumentDriver。
 * 与正文页同一篇时共用同一个正文会话（按库与正文 ID），两处编辑实时一致。
 * 栏头：返回栈里下面的视图、类型与标题、在页面中打开、放大、关闭。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor as SlateEditor } from "slate";
import { ChevronLeft, Maximize2, Minimize2, PanelRightOpen, X } from "lucide-react";
import type { EditorRef } from "@tau/editor";
import {
  Button,
  ErrorBoundary,
  FADE_SCROLL_CLASS,
  IconButton,
  Loading,
  cn,
  toast,
  useEdgeFade,
} from "@tau/ui";
import type { AssistViewProps } from "@/app/assistViews";
import { useShellStore } from "@/app/shellStore";
import AddTag from "@/components/AddTag";
import { CollaborativeTitleField } from "@/components/CollaborativeTitle";
import ContentEditor from "@/components/ContentEditor";
import { EditorBottomSpace } from "@/components/EditorBottomSpace";
import { parseEntityLocation } from "@/entity/locate";
import useCollaborationDocument from "@/hooks/useCollaborationDocument";
import useContentSession from "@/hooks/useContentSession";
import { useOverlayDismiss } from "@/page/PageProvider";
import { openEntity } from "@/services/open-content";
import {
  useActiveDockTarget,
  type ActiveContentDockTarget,
  type EbookDockExcerptPayload,
  type PdfDockExcerptPayload,
} from "@/services/active-dock-target";
import { recordLineage } from "@/commands/lineage";
import { bindDatabaseCommands } from "@/services/command-context";
import {
  captureMaterialActionScope,
  isMaterialActionActive,
} from "@/services/material-action-scope";
import { commitPdfExcerpt } from "../pdfExcerpt";
import { commitEbookExcerpt } from "../ebookExcerpt";
import { invalidatePdfRelated } from "@/features/pdfs/reader/pdfRelated";
import { invalidateEbookRelated } from "@/features/ebooks/reader/ebookRelated";
import useSettingStore from "@/stores/useSettingStore";
import { cardTitle } from "@/utils/card-title";
import {
  DOCK_CONTENT_DRIVERS,
  type DocumentDriver,
  type DocumentFields,
  type DockContentKind,
  type EditorDocument,
} from "../../editor-window/documentDrivers";
import { useEditorDocument } from "../../editor-window/useEditorDocument";
import { useContentDockI18n } from "../i18n";
import type { ContentDockParams } from "../openInDock";

export function ContentDock({ open, onClose, back, entry, update }: AssistViewProps) {
  const { t } = useContentDockI18n();
  const params = entry.params as ContentDockParams;
  const driver = DOCK_CONTENT_DRIVERS[params.kind];
  const { document, status, updateFields } = useEditorDocument(driver, params.id);
  const expanded = useShellStore(s => s.assistExpanded);
  const setExpanded = useShellStore(s => s.setAssistExpanded);
  useOverlayDismiss(() => setExpanded(false), open && expanded);

  const kindLabel = t(`type.${params.kind}`);
  const title = document ? documentTitle(driver, document) : "";
  const shownTitle =
    title ||
    (driver.hasTitle ? t("untitled") : t("fallbackTitle", { kind: kindLabel, id: params.id }));

  // 标题回写栈项：被盖住后，上层视图的返回按钮显示它
  const updateEntry = useRef(update);
  updateEntry.current = update;
  const documentId = document?.id;
  useEffect(() => {
    if (documentId !== undefined && entry.label !== shownTitle)
      updateEntry.current({ label: shownTitle });
  }, [documentId, entry.key, entry.label, shownTitle]);

  const openAsPage = () => {
    const at = parseEntityLocation(params.at);
    useShellStore.getState().closeAssist();
    void openEntity({ kind: params.kind, id: params.id }, at ? { at } : {}).catch(error =>
      toast.error(error instanceof Error ? error.message : String(error))
    );
  };
  const Icon = driver.icon;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 flex-none items-center gap-0.5 pr-2 pl-2">
        {back && (
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            title={t("back", { name: back.label })}
            onClick={back.go}
            className="mr-1 max-w-[9rem] flex-none px-2"
          >
            <span className="truncate">{back.label}</span>
          </Button>
        )}
        <div
          className="text-ink-1 flex min-w-0 flex-1 items-center gap-1.5 px-1.5"
          title={shownTitle}
        >
          <Icon
            size={14}
            strokeWidth={1.75}
            className="text-ink-3 flex-none"
            aria-label={kindLabel}
          />
          <span className="text-tau-sm truncate font-medium">
            {document ? shownTitle : kindLabel}
          </span>
        </div>
        <IconButton
          title={t("openPage")}
          aria-label={t("openPage")}
          className="size-7"
          disabled={status === "missing"}
          onClick={openAsPage}
        >
          <PanelRightOpen size={15} strokeWidth={1.75} />
        </IconButton>
        <IconButton
          title={expanded ? t("collapse") : t("expand")}
          aria-label={expanded ? t("collapse") : t("expand")}
          className="size-7"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <Minimize2 size={15} strokeWidth={1.75} />
          ) : (
            <Maximize2 size={15} strokeWidth={1.75} />
          )}
        </IconButton>
        <IconButton title={t("close")} aria-label={t("close")} className="size-7" onClick={onClose}>
          <X size={16} strokeWidth={1.75} />
        </IconButton>
      </div>
      {status === "ready" && document ? (
        <DockDocument
          open={open}
          shownTitle={shownTitle}
          driver={driver}
          kind={params.kind}
          document={document}
          at={params.at}
          updateFields={updateFields}
        />
      ) : status === "loading" ? (
        <Loading />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
          <span className="text-tau-body text-ink-1 font-medium">
            {t("missing", { kind: kindLabel })}
          </span>
          <span className="text-tau-meta text-ink-2">{t("missingHint")}</span>
        </div>
      )}
    </div>
  );
}

function documentTitle(driver: DocumentDriver<unknown, string>, document: EditorDocument) {
  return driver.hasTitle ? (document.title ?? "") : cardTitle(document, 20);
}

function DockDocument({
  open,
  shownTitle,
  driver,
  kind,
  document: doc,
  at,
  updateFields,
}: {
  open: boolean;
  shownTitle: string;
  driver: DocumentDriver<unknown, string>;
  kind: DockContentKind;
  document: EditorDocument;
  at?: string;
  updateFields: (fields: DocumentFields) => void;
}) {
  const { t } = useContentDockI18n();
  const editorRef = useRef<EditorRef>(null);
  const [readyEditor, setReadyEditor] = useState<SlateEditor | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  useEdgeFade(scrollEl);
  const databaseName = useSettingStore(s => s.setting.database.active);
  const source = useMemo(
    () =>
      kind === "diary-moment"
        ? { sourceType: "content" as const, sourceId: doc.contentId }
        : { sourceType: kind, sourceId: doc.id, sourceTitle: doc.title },
    [kind, doc.id, doc.contentId, doc.title]
  );
  const { entry } = useContentSession(doc.contentId, source);
  const collab = useCollaborationDocument(entry?.documentId, entry?.mode);
  const extensions = useMemo(() => driver.extensions?.(doc.id) ?? [], [driver, doc.id]);
  const loadTagSuggestions = driver.loadTagSuggestions
    ? () => driver.loadTagSuggestions?.(databaseName) ?? Promise.resolve([])
    : undefined;

  const writable = open && !collab.frozen && !collab.error && Boolean(readyEditor);
  const writableRef = useRef(writable);
  writableRef.current = writable;
  const activation = useMemo(() => ({}), [writable, readyEditor, kind, doc.id, databaseName]);
  const activationRef = useRef(activation);
  activationRef.current = activation;
  const insertPdfExcerpt = useCallback(
    async (payload: PdfDockExcerptPayload) => {
      const editor = editorRef.current?.getEditor();
      if (!editor || editor !== readyEditor || !writableRef.current) return false;
      const scope = captureMaterialActionScope({ databaseName });
      const commands = bindDatabaseCommands({ recordLineage }, scope);
      const requestActivation = activationRef.current;
      try {
        const committed = await commitPdfExcerpt(
          editor,
          payload,
          databaseName,
          () =>
            writableRef.current &&
            activationRef.current === requestActivation &&
            isMaterialActionActive(scope) &&
            editorRef.current?.getEditor() === editor,
          collab.binding?.prepareResource
        );
        if (!committed) return false;
        editorRef.current?.focus();
        void Promise.all([
          commands.recordLineage({
            src: { kind: "pdf", id: payload.pdfId },
            dst: { kind, id: doc.id },
            relation: "derived",
          }),
          ...(payload.annotationId
            ? [
                commands.recordLineage({
                  src: { kind: "pdf-annotation", id: payload.annotationId },
                  dst: { kind, id: doc.id },
                  relation: "excerpt_of",
                }),
              ]
            : []),
        ])
          .then(() => invalidatePdfRelated(databaseName, payload.pdfId))
          .catch(error => {
            if (isMaterialActionActive(scope))
              toast.error(error instanceof Error ? error.message : "关联摘录来源失败");
          });
        return true;
      } catch (error) {
        if (isMaterialActionActive(scope))
          toast.error(error instanceof Error ? error.message : "摘入文档失败");
        return false;
      }
    },
    [kind, doc.id, databaseName, readyEditor, collab.binding]
  );

  const insertEbookExcerpt = useCallback(
    async (payload: EbookDockExcerptPayload) => {
      const editor = editorRef.current?.getEditor();
      if (!editor || editor !== readyEditor || !writableRef.current) return false;
      const scope = captureMaterialActionScope({ databaseName });
      const commands = bindDatabaseCommands({ recordLineage }, scope);
      const requestActivation = activationRef.current;
      try {
        const committed = await commitEbookExcerpt(
          editor,
          payload,
          databaseName,
          () =>
            writableRef.current &&
            activationRef.current === requestActivation &&
            isMaterialActionActive(scope) &&
            editorRef.current?.getEditor() === editor,
          collab.binding?.prepareResource
        );
        if (!committed) return false;
        editorRef.current?.focus();
        void Promise.all([
          commands.recordLineage({
            src: { kind: "ebook", id: payload.bookId },
            dst: { kind, id: doc.id },
            relation: "derived",
          }),
          ...(payload.annotationId
            ? [
                commands.recordLineage({
                  src: { kind: "ebook-annotation", id: payload.annotationId },
                  dst: { kind, id: doc.id },
                  relation: "excerpt_of",
                }),
              ]
            : []),
        ])
          .then(() => invalidateEbookRelated(databaseName, payload.bookId))
          .catch(error => {
            if (isMaterialActionActive(scope))
              toast.error(error instanceof Error ? error.message : "关联摘录来源失败");
          });
        return true;
      } catch (error) {
        if (isMaterialActionActive(scope))
          toast.error(error instanceof Error ? error.message : "摘入文档失败");
        return false;
      }
    },
    [kind, doc.id, databaseName, readyEditor, collab.binding]
  );

  const dockTarget = useMemo<ActiveContentDockTarget>(
    () => ({
      kind: "content",
      entityKind: kind,
      entityId: doc.id,
      title: shownTitle,
      databaseName,
      insertPdfExcerpt,
      insertEbookExcerpt,
    }),
    [kind, doc.id, shownTitle, databaseName, insertPdfExcerpt, insertEbookExcerpt]
  );
  useActiveDockTarget(dockTarget, writable);

  return (
    <div ref={setScrollEl} className={cn(FADE_SCROLL_CLASS, "min-h-0 flex-1")}>
      <div className="flex min-h-full flex-col px-6 pt-2">
        {driver.hasTitle && (
          <CollaborativeTitleField
            binding={collab.binding}
            article={collab.article}
            frozen={collab.frozen}
            error={collab.error}
            defaultValue={doc.title}
            placeholder={t("titlePlaceholder")}
            contentEditable
            onChange={value => updateFields({ title: value })}
            onPressEnter={() => editorRef.current?.focus()}
            className="text-ink-1 mb-4 text-[21px] leading-[1.35] font-semibold outline-none [--placeholder-color:var(--tau-ink-3)]"
          />
        )}
        <div
          className="min-h-[120px] cursor-text"
          onMouseDown={event => {
            if (event.target !== event.currentTarget) return;
            event.preventDefault();
            editorRef.current?.focus();
          }}
        >
          <ErrorBoundary>
            <ContentEditor
              ref={editorRef}
              onReady={setReadyEditor}
              contentId={doc.contentId}
              source={source}
              initValue={doc.content}
              at={at}
              onChange={content => updateFields({ content })}
              extensions={extensions}
              readonly={false}
              editingContext={{ entityType: kind, entityId: doc.id }}
            />
          </ErrorBoundary>
        </div>
        {driver.hasTags && (
          <AddTag
            divided
            tags={doc.tags ?? []}
            loadSuggestions={loadTagSuggestions}
            addTag={tag => updateFields({ tags: [...(doc.tags ?? []), tag] })}
            removeTag={tag => updateFields({ tags: (doc.tags ?? []).filter(item => item !== tag) })}
            editTag={(oldTag, newTag) =>
              updateFields({ tags: (doc.tags ?? []).map(tag => (tag === oldTag ? newTag : tag)) })
            }
          />
        )}
        <EditorBottomSpace editorRef={editorRef} grow />
      </div>
    </div>
  );
}
