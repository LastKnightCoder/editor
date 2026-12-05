import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
/**
 * 文档类资料的统一 Markdown 阅读器：
 * 复用独立 Markdown 窗口的 @tau/editor + MarkdownViewportSurface 块级虚拟化底座，
 * 通过 @tau/markdown 的 positionMap 实现 :vlref 毫秒级直达定位，并接入 GlobalFindBar 全文档 ⌘F 查找。
 */

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { Editor as SlateEditor, type Descendant } from "slate";
import { ReactEditor } from "slate-react";
import { Editor, type EditorRef } from "@tau/editor";
import { PositionMapper } from "@tau/markdown";
import { ErrorBoundary, FadeScroll } from "@tau/ui";
import { cancelVLResourceDocument, readVLResourceDocument } from "@/commands/vibe-learning";
import { getMarkdownFileKit } from "@/services/editorKit";
import { useFindSource, type FindSource } from "@/components/GlobalFindBar/findOwner";
import {
  MarkdownViewportSurface,
  createMarkdownContentPreparer,
  createMarkdownViewport,
  createRichFind,
  emptyFindResults,
  needsMarkdownViewport,
  markdownNodeText,
  type MarkdownViewport,
} from "@/components/MarkdownViewport";
import type { VLResource } from "@/types/vibe-learning";
import type { VLCitationTarget } from "@/utils/vlCitation";
import { resolveCitationBlockIndex } from "./citationPosition";

const t = notebookTranslator.t;

export interface CitationJumpRequest extends VLCitationTarget {
  seq: number;
}

interface MarkdownReaderProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  jumpTarget?: CitationJumpRequest | null;
}

export interface MarkdownReaderRef {
  getSelectedText(): string | null;
}

interface LoadedMarkdownDocument {
  key: string;
  source: string;
  content: Descendant[];
  positionMap: PositionMapper;
  viewport: MarkdownViewport;
  useViewport: boolean;
  truncated: boolean;
}

export const MarkdownReader = forwardRef<MarkdownReaderRef, MarkdownReaderProps>(
  function MarkdownReader({ resource, projectId, mainDbName, jumpTarget }, ref) {
    useNotebookI18n();
    const kit = useMemo(() => getMarkdownFileKit(), []);
    const prepareContent = useMemo(() => createMarkdownContentPreparer(kit), [kit]);
    const editorRef = useRef<EditorRef>(null);
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
    const [docState, setDocState] = useState<LoadedMarkdownDocument | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<{ message?: string } | null>(null);
    const [viewportReady, setViewportReady] = useState(false);

    const requestSeqRef = useRef(0);
    const highlightedElRef = useRef<HTMLElement | null>(null);
    const releasePinnedRef = useRef<(() => void) | undefined>(undefined);
    const appliedJumpSeqRef = useRef<number>(0);
    const findListenersRef = useRef(new Set<() => void>());

    useImperativeHandle(
      ref,
      () => ({
        getSelectedText() {
          const editor = editorRef.current?.getEditor();
          const root = editorRef.current?.getEditableElement();
          const selection = root?.ownerDocument.getSelection();
          if (
            !editor ||
            !root ||
            !selection ||
            selection.isCollapsed ||
            !root.contains(selection.anchorNode) ||
            !root.contains(selection.focusNode)
          )
            return null;
          const range = ReactEditor.toSlateRange(editor, selection, {
            exactMatch: false,
            suppressThrow: true,
          });
          return range
            ? SlateEditor.fragment(editor, range).map(markdownNodeText).join("\n\n")
            : null;
        },
      }),
      []
    );

    const viewport = docState?.viewport;
    const richReady = Boolean(docState && (!docState.useViewport || viewportReady));

    const notifyFindSubscribers = useMemoizedFn(() => {
      for (const listener of findListenersRef.current) listener();
    });

    const clearHighlight = useMemoizedFn(() => {
      const prev = highlightedElRef.current;
      if (prev) {
        prev.removeAttribute("data-vl-cited");
        prev.style.backgroundColor = "";
        prev.style.borderLeft = "";
        prev.style.paddingLeft = "";
        prev.style.borderRadius = "";
        highlightedElRef.current = null;
      }
      releasePinnedRef.current?.();
      releasePinnedRef.current = undefined;
    });

    const applyHighlight = useMemoizedFn((el: HTMLElement) => {
      el.setAttribute("data-vl-cited", "true");
      el.style.backgroundColor = "color-mix(in srgb, var(--tau-accent) 14%, transparent)";
      el.style.borderLeft = "2.5px solid var(--tau-accent)";
      el.style.paddingLeft = "10px";
      el.style.borderRadius = "6px";
      highlightedElRef.current = el;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    useEffect(() => {
      const seq = ++requestSeqRef.current;
      const requestId = crypto.randomUUID();
      let pending = true;
      clearHighlight();
      appliedJumpSeqRef.current = 0;
      setDocState(null);
      setViewportReady(false);
      setError(null);
      setLoading(true);
      scrollEl?.scrollTo({ top: 0 });

      const loadFullMarkdown = async () => {
        try {
          const result = await readVLResourceDocument({
            requestId,
            projectId,
            mainDbName,
            resourceId: resource.id,
          });
          if (seq !== requestSeqRef.current) return;
          if (!result.success) {
            setError({ message: result.error });
            setLoading(false);
            return;
          }
          const content = prepareContent(result.content);
          const positionMap = new PositionMapper();
          for (const mapping of result.mappings) {
            if (mapping.type === "text") positionMap.addTextMapping(mapping);
            else positionMap.addElementMapping(mapping);
          }
          const useViewport = needsMarkdownViewport(content);

          setDocState({
            key: `${mainDbName}:${projectId}:${resource.id}:${seq}`,
            source: result.source,
            content,
            positionMap,
            viewport: createMarkdownViewport(),
            useViewport,
            truncated: result.truncated,
          });
          setViewportReady(!useViewport);
          setLoading(false);
        } catch (err) {
          if (seq !== requestSeqRef.current) return;
          setError({ message: err instanceof Error ? err.message : undefined });
          setLoading(false);
        } finally {
          pending = false;
        }
      };

      void loadFullMarkdown();

      return () => {
        requestSeqRef.current += 1;
        clearHighlight();
        if (pending) {
          void cancelVLResourceDocument(requestId).catch(err => {
            console.warn("[Notebook] 取消资料读取失败", err);
          });
        }
      };
      // 换资料时重新加载；scrollEl 仅用于回到顶部
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mainDbName, projectId, resource.id, resource.markdownPath, prepareContent, clearHighlight]);

    // 文档切换或虚拟视口就绪后通知 GlobalFindBar 刷新检索结果
    useEffect(() => {
      notifyFindSubscribers();
    }, [docState, richReady, notifyFindSubscribers]);

    const [findRichText] = useState(createRichFind);
    const findSource = useMemo<FindSource>(
      () => ({
        search(query) {
          const editor = editorRef.current?.getEditor();
          return richReady && editor
            ? findRichText(editor, query, docState?.useViewport ? viewport : undefined, scrollEl)
            : emptyFindResults;
        },
        subscribe(listener) {
          findListenersRef.current.add(listener);
          return () => {
            findListenersRef.current.delete(listener);
          };
        },
      }),
      [docState?.useViewport, findRichText, richReady, scrollEl, viewport]
    );
    useFindSource(findSource);

    // :vlref 引用跳转：经 positionMap 直接算出顶层块索引，虚拟视口立即钉住并高亮滚入
    useEffect(() => {
      if (
        !jumpTarget ||
        jumpTarget.resourceId !== resource.id ||
        jumpTarget.seq === appliedJumpSeqRef.current ||
        !docState ||
        !richReady ||
        error
      ) {
        return;
      }

      const editor = editorRef.current?.getEditor();
      if (!editor) return;

      const blockIndex = resolveCitationBlockIndex({
        source: docState.source,
        content: docState.content,
        positionMap: docState.positionMap,
        target: jumpTarget,
      });
      if (blockIndex === null) return;

      clearHighlight();

      const frame = requestAnimationFrame(() => {
        const currentEditor = editorRef.current?.getEditor();
        if (!currentEditor) return;
        if (docState.useViewport && viewport) {
          releasePinnedRef.current = viewport.retainPinnedTarget(currentEditor, blockIndex);
        }
        const targetNode = currentEditor.children[blockIndex];
        if (!targetNode) return;
        try {
          const element =
            (docState.useViewport && viewport
              ? viewport.anchor(currentEditor, targetNode)
              : null) ?? ReactEditor.toDOMNode(currentEditor, targetNode);
          if (element) {
            applyHighlight(element);
            appliedJumpSeqRef.current = jumpTarget.seq;
          }
        } catch {
          // 节点可能正随资料切换卸载
        }
      });

      return () => cancelAnimationFrame(frame);
    }, [
      jumpTarget,
      resource.id,
      docState,
      richReady,
      error,
      viewport,
      applyHighlight,
      clearHighlight,
    ]);

    return (
      <FadeScroll scrollRef={setScrollEl} className="min-h-0 flex-1">
        <div className="mx-auto max-w-[760px] px-10 pt-2 pb-16">
          {error ? (
            <p className="text-tau-meta text-danger py-6 text-center">
              {t("reader.error", { error: error.message || t("reader.failed") })}
            </p>
          ) : loading || !docState ? (
            <div className="flex justify-center py-12">
              <Loader2 className="text-ink-3 size-5 animate-spin" strokeWidth={1.75} />
            </div>
          ) : (
            <>
              {docState.useViewport && viewport ? (
                <MarkdownViewportSurface
                  key={docState.key}
                  kit={kit}
                  content={docState.content}
                  editorRef={editorRef}
                  scrollEl={scrollEl}
                  readOnly
                  viewport={viewport}
                  onReadyChange={setViewportReady}
                />
              ) : (
                <ErrorBoundary>
                  <Editor
                    key={docState.key}
                    kit={kit}
                    ref={editorRef}
                    initValue={docState.content}
                    history={false}
                    readonly
                  />
                </ErrorBoundary>
              )}
              {docState.truncated && (
                <p className="border-line-1 bg-hover/40 text-tau-meta text-ink-3 rounded-tau-md mt-6 border px-4 py-2.5 text-center">
                  {t("reader.truncated")}
                </p>
              )}
            </>
          )}
        </div>
      </FadeScroll>
    );
  }
);
