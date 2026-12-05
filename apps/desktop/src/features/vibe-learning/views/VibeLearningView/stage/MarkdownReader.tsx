import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
/**
 * 文档类资料的统一 Markdown 阅读器：
 * 复用独立 Markdown 窗口的 @tau/editor + MarkdownViewportSurface 块级虚拟化底座，
 * 通过 @tau/markdown 的 positionMap 实现 :vlref 毫秒级直达定位，并接入 GlobalFindBar 全文档 ⌘F 查找。
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Loader2 } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { Editor as SlateEditor, Range as SlateRange, type Descendant } from "slate";
import { ReactEditor } from "slate-react";
import { Editor, type EditorRef } from "@tau/editor";
import { PositionMapper } from "@tau/markdown";
import { ErrorBoundary, FadeScroll } from "@tau/ui";
import { cancelVLResourceDocument, readVLResourceDocument } from "@/commands/vibe-learning";
import { getMarkdownFileKit } from "@/services/editorKit";
import { useFindSource, type FindSource } from "@/components/GlobalFindBar/findOwner";
import {
  ContentOutlineRail,
  extractContentHeaders,
  resolveEditorHeaderAnchor,
  type OutlineHeader,
} from "@/components/ContentOutline";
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
import type { ReadingSelectionSnapshot } from "./readingExcerpt";

const t = notebookTranslator.t;

export interface CitationJumpRequest extends VLCitationTarget {
  seq: number;
}

interface MarkdownReaderProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  jumpTarget?: CitationJumpRequest | null;
  /** 随正文一起滚动的顶部插槽（如可折叠资料导读卡） */
  topSlot?: ReactNode;
  /** 提取到文档标题树后通知外层（供阶段头部目录弹层消费） */
  onHeadersChange?: (headers: OutlineHeader[]) => void;
}

export interface MarkdownReaderRef {
  getSelectedText(): string | null;
  getSelectionSnapshot(): ReadingSelectionSnapshot | null;
  scrollToHeading(headingIndex: number): void;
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
  function MarkdownReader(
    { resource, projectId, mainDbName, jumpTarget, topSlot, onHeadersChange },
    ref
  ) {
    useNotebookI18n();
    const kit = useMemo(() => getMarkdownFileKit(), []);
    const prepareContent = useMemo(() => createMarkdownContentPreparer(kit), [kit]);
    const editorRef = useRef<EditorRef>(null);
    const topSlotRef = useRef<HTMLDivElement>(null);
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
    const [docState, setDocState] = useState<LoadedMarkdownDocument | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<{ message?: string } | null>(null);
    const [viewportReady, setViewportReady] = useState(false);

    const requestSeqRef = useRef(0);
    const highlightedElRef = useRef<HTMLElement | null>(null);
    const releasePinnedRef = useRef<(() => void) | undefined>(undefined);
    const cancelNavigationRef = useRef<(() => void) | undefined>(undefined);
    const appliedJumpSeqRef = useRef<number>(0);
    const findListenersRef = useRef(new Set<() => void>());

    const viewport = docState?.viewport;
    const richReady = Boolean(docState && (!docState.useViewport || viewportReady));

    const headers = useMemo(() => extractContentHeaders(docState?.content), [docState?.content]);
    const headingIndexes = useMemo(
      () =>
        docState?.content.flatMap((node, index) => (node.type === "header" ? [index] : [])) ?? [],
      [docState?.content]
    );
    const resolveOutlineAnchor = useCallback(
      (_header: OutlineHeader, index: number): HTMLElement | null => {
        const editor = editorRef.current?.getEditor();
        const blockIndex = headingIndexes[index];
        const node = blockIndex !== undefined ? editor?.children[blockIndex] : undefined;
        return (
          (editor && node && docState?.useViewport ? viewport?.anchor(editor, node) : null) ??
          resolveEditorHeaderAnchor(editor, index)
        );
      },
      [docState?.useViewport, headingIndexes, viewport]
    );

    useEffect(() => {
      onHeadersChange?.(headers);
    }, [headers, onHeadersChange]);

    useEffect(() => () => onHeadersChange?.([]), [onHeadersChange]);

    const notifyFindSubscribers = useMemoizedFn(() => {
      for (const listener of findListenersRef.current) listener();
    });

    const clearHighlight = useMemoizedFn(() => {
      cancelNavigationRef.current?.();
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

    const scrollToHeading = useMemoizedFn((headingIndex: number) => {
      const editor = editorRef.current?.getEditor();
      const blockIndex = headingIndexes[headingIndex];
      if (!editor || !scrollEl || !richReady || blockIndex === undefined) return;
      clearHighlight();
      const release = docState?.useViewport
        ? viewport?.retainPinnedTarget(editor, blockIndex)
        : undefined;
      releasePinnedRef.current = release;
      const request = requestSeqRef.current;
      let active = true;
      let frame = 0;
      let observer: ResizeObserver | undefined;
      const stop = () => {
        if (!active) return;
        active = false;
        cancelAnimationFrame(frame);
        observer?.disconnect();
        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
          scrollEl.removeEventListener(event, stop);
        release?.();
        if (releasePinnedRef.current === release) releasePinnedRef.current = undefined;
        if (cancelNavigationRef.current === stop) cancelNavigationRef.current = undefined;
      };
      const align = () => {
        frame = 0;
        if (!active) return;
        if (request !== requestSeqRef.current || editorRef.current?.getEditor() !== editor) {
          stop();
          return;
        }
        const node = editor.children[blockIndex];
        if (!node) return;
        try {
          const target = docState?.useViewport
            ? viewport?.anchor(editor, node)
            : ReactEditor.toDOMNode(editor, node);
          if (!target) return;
          if (docState?.useViewport) {
            // 远距离定位不用平滑动画，邻块挂载改变高度后继续按真实几何校正。
            const delta =
              target.getBoundingClientRect().top -
              scrollEl.getBoundingClientRect().top -
              scrollEl.clientTop;
            if (Math.abs(delta) > 1)
              scrollEl.scrollTo({
                top: Math.max(0, scrollEl.scrollTop + delta),
                behavior: "instant",
              });
          } else {
            target.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        } catch {
          stop();
        }
      };
      const schedule = () => {
        if (active && !frame) frame = requestAnimationFrame(align);
      };
      cancelNavigationRef.current = stop;
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
        scrollEl.addEventListener(event, stop, { passive: true });
      const root = editorRef.current?.getEditableElement();
      if (docState?.useViewport && root) {
        observer = new ResizeObserver(schedule);
        observer.observe(root);
        observer.observe(scrollEl);
        if (topSlotRef.current) observer.observe(topSlotRef.current);
      }
      schedule();
    });

    useImperativeHandle(ref, () => {
      const readSelection = (): ReadingSelectionSnapshot | null => {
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
        if (!range) return null;
        const text = SlateEditor.fragment(editor, range).map(markdownNodeText).join("\n\n");
        if (!text.trim()) return null;

        const positionMap = docState?.positionMap;
        if (!positionMap) return { text };

        const [start, end] = SlateRange.edges(range);
        const startMd =
          positionMap.slateToMarkdown(start) ??
          positionMap.slateToMarkdown({ path: [start.path[0], 0], offset: 0 });
        const endMd =
          positionMap.slateToMarkdown(end) ??
          positionMap.slateToMarkdown({ path: [end.path[0], 0], offset: 0 });

        const startLine = startMd ? startMd.line + 1 : undefined;
        const endLine = endMd ? Math.max(startLine ?? 1, endMd.line + 1) : startLine;
        return {
          text,
          ...(typeof startLine === "number" ? { startLine } : {}),
          ...(typeof endLine === "number" ? { endLine } : {}),
        };
      };

      return {
        getSelectedText() {
          return readSelection()?.text ?? null;
        },
        getSelectionSnapshot: readSelection,
        scrollToHeading,
      };
    }, [docState?.positionMap, scrollToHeading]);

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
          const preparedPaths = new Map<string, number[]>();
          const content = prepareContent(result.content, undefined, (source, prepared) => {
            preparedPaths.set(source.join(","), prepared);
          });
          const preparedPath = (source: number[]) => {
            for (let length = source.length; length > 0; length -= 1) {
              const prefix = preparedPaths.get(source.slice(0, length).join(","));
              if (prefix) return [...prefix, ...source.slice(length)];
            }
            return source;
          };
          const positionMap = new PositionMapper();
          for (const mapping of result.mappings) {
            if (mapping.type === "text") {
              positionMap.addTextMapping({
                ...mapping,
                slateTextPath: preparedPath(mapping.slateTextPath),
              });
            } else {
              positionMap.addElementMapping({
                ...mapping,
                slateElementPath: preparedPath(mapping.slateElementPath),
              });
            }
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
          cancelNavigationRef.current?.();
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
      <FadeScroll scrollRef={setScrollEl} className="@container min-h-0 flex-1">
        {richReady && headers.length > 0 && (
          <div className="hidden @[360px]:contents">
            <ContentOutlineRail
              headers={headers}
              scrollEl={scrollEl}
              resolveAnchor={resolveOutlineAnchor}
              onNavigate={(_header, index) => scrollToHeading(index)}
              gutterWidth="max(40px, calc((100cqi - 680px) / 2))"
              top={16}
            />
          </div>
        )}
        <div ref={topSlotRef}>{topSlot}</div>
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
