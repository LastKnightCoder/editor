import { useMarkdownImportI18n } from "../i18n";
import { useMemo, useRef, useState, useSyncExternalStore, type UIEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, FolderOpen, Layers, List, Newspaper } from "lucide-react";
import { Editor, type EditorDocument, type EditorRef } from "@tau/editor";
import { Node, type Descendant, type Editor as SlateEditor } from "slate";
import { ReactEditor } from "slate-react";
import { createNodeDocument, NodeTree, type ContentNode } from "@tau/collaboration";
import { createNodeTreeDocument } from "@tau/editor-collab";
import { mobileContentPlugins } from "../../../app/plugins/content";
import { EditorKitPending } from "../../../components/EditorKitPending";
import { PageHeader, PageHeaderButton, PageHeaderTextButton } from "../../../components/PageHeader";
import { ActionSheet } from "../../../components/ActionSheet";
import { SnapSheet, type SnapSheetState } from "../../../components/SnapSheet";
import { toast } from "../../../components/toast";
import { useAppContext } from "../../../app/AppContext";
import * as tauri from "../../../services/tauri";
import { useMobileContentKit } from "../../../services/editorKit";
import { useSingleFlight } from "../../../hooks/useSingleFlight";
import { useEdgeFade } from "../../../hooks/useScrollState";
import { getContentLength } from "../../cards/editorContentUtils";
import { useInvalidateArticles } from "../../articles/queries";
import { useInvalidateProjects, useProjectsQuery } from "../../projects/queries";
import { createPageSchema, definePage, paramString, useNavigator, usePage } from "../../../router";
import { parseIncomingMarkdown } from "../parseIncomingMarkdown";
import type { Project } from "../../../types";
import { usePageResourceEffect } from "../../../router/PageResourceScope";

const markdownImportSchema = createPageSchema({
  title: paramString(""),
  markdown: paramString(""),
});
type MarkdownImportParams = typeof markdownImportSchema.type;

const TOC_SHEET_STATES: SnapSheetState[] = ["normal"];
const STICKY_TITLE_SCROLL_THRESHOLD = 56;
const CHARS_PER_MINUTE = 350;

type MarkdownHeading = {
  blockIndex: number;
  level: number;
  text: string;
};

type LooseBlock = {
  type?: string;
  level?: number;
};

function extractMarkdownMeta(nodes: readonly Descendant[]): {
  firstH1Text: string | null;
  headings: MarkdownHeading[];
} {
  let firstH1Text: string | null = null;
  let seenNonEmptyBlock = false;
  const headings: MarkdownHeading[] = [];

  nodes.forEach((node, blockIndex) => {
    const text = Node.string(node).trim();
    const block = node as LooseBlock;
    const level = block.type === "header" && typeof block.level === "number" ? block.level : null;

    if (!seenNonEmptyBlock && text.length > 0) {
      seenNonEmptyBlock = true;
      if (level === 1) {
        firstH1Text = text;
      }
    }

    if (level !== null && text.length > 0) {
      headings.push({
        blockIndex,
        level: Math.min(6, Math.max(1, level)),
        text,
      });
    }
  });

  return { firstH1Text, headings };
}

/** 外部打开的 Markdown：暖纸只读预览，顶栏「保存」拉起 ActionSheet 决定导入形态 */
function MarkdownImportScreen() {
  const { t, locale } = useMarkdownImportI18n();
  const { params } = usePage<MarkdownImportParams>();
  const navigator = useNavigator();
  const app = useAppContext();
  const kit = useMobileContentKit("read");
  const invalidateArticles = useInvalidateArticles();
  const invalidateProjects = useInvalidateProjects();
  const [saveSheetOpen, setSaveSheetOpen] = useState(false);
  const [projectSheetOpen, setProjectSheetOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [showStickyTitle, setShowStickyTitle] = useState(false);
  const [importing, setImporting] = useState(false);
  const projectsQuery = useProjectsQuery();
  const scrollRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorRef | null>(null);
  useEdgeFade(scrollRef);

  const pluginRevision = useSyncExternalStore(
    mobileContentPlugins.subscribe,
    mobileContentPlugins.getRevision,
    mobileContentPlugins.getRevision
  );
  const parsed = useQuery({
    queryKey: ["markdown-import", params.markdown, pluginRevision],
    queryFn: () => parseIncomingMarkdown(params.markdown),
    retry: false,
  });
  const [document, setDocument] = useState<EditorDocument>();
  const [previewError, setPreviewError] = useState<string>();
  usePageResourceEffect(() => {
    setDocument(undefined);
    setPreviewError(undefined);
    if (!parsed.data) return;
    let cancelled = false;
    let tree: NodeTree | undefined;
    void (async () => {
      const versions = await mobileContentPlugins.prepareEditorContracts(kit.extensions);
      const doc = await createNodeDocument(
        { documentId: "markdown-preview", baselineId: "markdown-preview", epoch: 0 },
        {
          title: "",
          bannerBg: "",
          bannerPosition: "center",
          content: parsed.data!.content as ContentNode[],
        },
        parsed.data!.contracts
      );
      if (cancelled) {
        doc.destroy();
        return;
      }
      tree = new NodeTree(doc);
      setDocument(
        createNodeTreeDocument(tree, { versions, readonly: true, normalizeOnConnect: false })
      );
    })().catch(error => {
      if (!cancelled) setPreviewError(String(error));
    });
    return () => {
      cancelled = true;
      tree?.dispose();
      tree?.doc.destroy();
    };
  }, [parsed.data, kit]);

  const count = useMemo(() => getContentLength(parsed.data?.content ?? []), [parsed.data]);
  const { firstH1Text, headings } = useMemo(
    () => extractMarkdownMeta((parsed.data?.content ?? []) as Descendant[]),
    [parsed.data]
  );
  const minHeadingLevel = useMemo(
    () => (headings.length ? Math.min(...headings.map(item => item.level)) : 1),
    [headings]
  );

  const sourceTitle = params.title.trim();
  const title = params.title || "未命名";
  const displayTitle = sourceTitle || t("untitled");
  const headerTitle = firstH1Text || displayTitle;
  const readMinutes = Math.max(1, Math.ceil(count / CHARS_PER_MINUTE));
  const projects = (projectsQuery.data?.pages.flatMap(page => page.items) ?? []).filter(
    project => !project.archived
  );

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const next = event.currentTarget.scrollTop > STICKY_TITLE_SCROLL_THRESHOLD;
    setShowStickyTitle(prev => (prev === next ? prev : next));
  };

  const jumpToHeading = (blockIndex: number) => {
    setTocOpen(false);
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;

    let targetDom: HTMLElement | null = null;
    const slateEditor = editorRef.current?.getEditor() as SlateEditor | undefined;
    const targetNode = slateEditor?.children[blockIndex];
    if (slateEditor && targetNode) {
      try {
        targetDom = ReactEditor.toDOMNode(slateEditor as ReactEditor, targetNode);
      } catch {
        targetDom = null;
      }
    }
    if (!targetDom) {
      const fallback = editorRef.current?.getEditableElement()?.children[blockIndex];
      targetDom = fallback instanceof HTMLElement ? fallback : null;
    }
    if (!targetDom) return;

    const top =
      scrollEl.scrollTop +
      targetDom.getBoundingClientRect().top -
      scrollEl.getBoundingClientRect().top -
      12;
    scrollEl.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  };

  // 创建非幂等：single flight 防连点重复导入
  const runImport = useSingleFlight(async (create: () => Promise<void>) => {
    if (!parsed.data) return;
    setImporting(true);
    try {
      await create();
    } catch (error) {
      app.presentError(error, t("importFailed"));
    } finally {
      setImporting(false);
    }
  });

  const importAsCard = () =>
    runImport(async () => {
      const card = await tauri.createQuickCard({ ...parsed.data!, count });
      void app.refreshCardsSafe({ page: 1 });
      toast({ type: "success", text: t("cardDone") });
      navigator.replace("contentDetail", { cardId: card.id });
    });

  const importAsArticle = () =>
    runImport(async () => {
      const article = await tauri.articleCreate({ title, ...parsed.data!, count });
      invalidateArticles();
      toast({ type: "success", text: t("articleDone") });
      navigator.replace("articleEditor", { articleId: article.id });
    });

  const importToProject = (project: Project) =>
    runImport(async () => {
      setProjectSheetOpen(false);
      const item = await tauri.projectItemCreate({
        projectId: project.id,
        title,
        itemType: "document",
        ...parsed.data!,
        count,
      });
      invalidateProjects();
      toast({ type: "success", text: t("projectDone", { title: project.title }) });
      navigator.replace("projectDocEditor", { itemId: item.id, projectTitle: project.title });
    });

  const openProjectSheet = () => {
    if (projectsQuery.isSuccess && projects.length === 0) {
      toast({ type: "info", text: t("noProjects") });
      return;
    }
    setProjectSheetOpen(true);
  };

  const wordCountLabel = t("wordCount", { count, amount: count.toLocaleString(locale) });

  return (
    <div className="mobile-paper-page bg-surface fixed inset-0 z-50">
      <div className="mobile-kb-screen flex flex-col">
        <PageHeader
          onBack={() => navigator.goBack("ui")}
          center={
            <span
              className={`text-ink-1 block truncate text-center text-[15px] font-bold transition-all duration-200 ${
                showStickyTitle
                  ? "translate-y-0 opacity-100"
                  : "pointer-events-none translate-y-1 opacity-0"
              }`}
            >
              {headerTitle}
            </span>
          }
          actions={
            <>
              {headings.length >= 2 ? (
                <PageHeaderButton
                  icon={<List size={20} />}
                  aria-label={t("toc")}
                  onClick={() => setTocOpen(true)}
                />
              ) : null}
              <PageHeaderTextButton
                tone="primary"
                disabled={importing || !parsed.data}
                onClick={() => setSaveSheetOpen(true)}
                className="disabled:opacity-45"
              >
                {t("save")}
              </PageHeaderTextButton>
            </>
          }
        />

        <div className="flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto px-6"
          >
            <div className="pt-1 pb-4">
              <div className="mb-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bg-tag-2-soft text-tag-2 inline-flex items-center gap-1 rounded-full px-2.5 py-[3px] text-[12px] font-semibold">
                    <FileText size={12} strokeWidth={2.3} aria-hidden />
                    {t("externalMarkdown")}
                  </span>
                  <span className="text-ink-3 text-[12.5px] font-medium tabular-nums">
                    {wordCountLabel}
                    {count > 0 ? ` · ${t("readMinutes", { minutes: readMinutes })}` : ""}
                  </span>
                </div>

                {firstH1Text ? (
                  sourceTitle && sourceTitle !== firstH1Text ? (
                    <p className="text-ink-3 mt-2 truncate text-[12.5px]">{sourceTitle}</p>
                  ) : null
                ) : (
                  <h1 className="text-ink-1 mobile-reading-font mt-3 text-[25px] leading-[1.3] font-bold tracking-[-0.015em] break-words">
                    {displayTitle}
                  </h1>
                )}
              </div>

              <div>
                {parsed.error || previewError ? (
                  <p role="alert" className="text-danger text-sm">
                    {parsed.error?.message ?? previewError}
                  </p>
                ) : document ? (
                  <Editor
                    ref={editorRef}
                    key={params.markdown}
                    kit={kit}
                    document={document}
                    readonly
                    className="mobile-card-editor-content mobile-markdown-preview"
                  />
                ) : (
                  <EditorKitPending />
                )}
              </div>
            </div>
          </div>
        </div>

        <ActionSheet
          open={saveSheetOpen}
          kind={t("externalMarkdown")}
          title={headerTitle}
          subtitle={t("saveSubtitle")}
          items={[
            {
              key: "card",
              label: t("saveCard"),
              desc: t("saveCardDesc"),
              icon: <Layers size={17} />,
              tone: "lilac",
              onClick: () => void importAsCard(),
            },
            {
              key: "article",
              label: t("saveArticle"),
              desc: t("saveArticleDesc"),
              icon: <Newspaper size={17} />,
              tone: "apricot",
              onClick: () => void importAsArticle(),
            },
            {
              key: "project",
              label: t("saveProject"),
              desc: t("saveProjectDesc"),
              icon: <FolderOpen size={17} />,
              tone: "sage",
              onClick: openProjectSheet,
            },
          ]}
          onClose={() => setSaveSheetOpen(false)}
        />

        <ActionSheet
          open={projectSheetOpen}
          title={t("projectTitle")}
          subtitle={t("projectSubtitle", { title: headerTitle })}
          items={projects.map(project => ({
            key: String(project.id),
            label: project.title,
            icon: <FolderOpen size={16} />,
            tone: "sage",
            onClick: () => void importToProject(project),
          }))}
          onClose={() => setProjectSheetOpen(false)}
        />

        <SnapSheet
          open={tocOpen}
          states={TOC_SHEET_STATES}
          normalHeight={0.56}
          onClose={() => setTocOpen(false)}
          containerClassName="mobile-paper-page"
        >
          <SnapSheet.Handle />
          <div className="border-line-2 border-b px-6 pb-3.5">
            <div className="text-ink-1 text-[17px] font-bold">{t("tocTitle")}</div>
            <div className="text-ink-3 mt-0.5 text-[12px]">
              {t("tocSubtitle", { count: headings.length })}
            </div>
          </div>
          <SnapSheet.Scroll className="px-3 py-2">
            {headings.map(item => (
              <button
                key={`${item.blockIndex}-${item.level}`}
                type="button"
                onClick={() => jumpToHeading(item.blockIndex)}
                className="active:bg-hover flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[14px] transition-colors"
                style={{ paddingLeft: 12 + (item.level - minHeadingLevel) * 14 }}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    item.level === 2 ? "bg-accent" : "bg-ink-3 opacity-65"
                  }`}
                  aria-hidden
                />
                <span
                  className={`truncate ${
                    item.level <= 2 ? "text-ink-1 font-semibold" : "text-ink-2 font-medium"
                  }`}
                >
                  {item.text}
                </span>
              </button>
            ))}
          </SnapSheet.Scroll>
        </SnapSheet>
      </div>
    </div>
  );
}

export default definePage({
  key: "markdownImport",
  match: "single",
  params: markdownImportSchema.schema,
  component: MarkdownImportScreen,
});
