import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
/**
 * 文档类资料的文本阅读：分段读取转换后的 Markdown（每段在空行处切开，不截断段落），
 * 触底自动续读；支持引用跳转按需续读到目标位置并高亮对应段落。
 */

import { useEffect, useRef, useState } from "react";
import {
  citationSourceOffset,
  findCitationBlock,
  remarkCitationPosition,
} from "./citationPosition";
import { Loader2 } from "lucide-react";
import { useMemoizedFn } from "ahooks";
import { FadeScroll } from "@tau/ui";
import useTheme from "@/hooks/useTheme";
import { readVLResourceRange } from "@/commands/vibe-learning";
import { useChatMarkdownComponents } from "@/components/ChatUI";
import { MarkdownProvider } from "@/components/ChatSidebar/MarkdownContext";
import MarkdownRenderer from "@/components/ChatSidebar/MarkdownRenderer";
import type { VLResource } from "@/types/vibe-learning";
import type { VLCitationTarget } from "@/utils/vlCitation";
const t = notebookTranslator.t;

const CHUNK = 60_000;
const citationPlugins = [remarkCitationPosition];

export interface CitationJumpRequest extends VLCitationTarget {
  seq: number;
}

/** 在块尾附近找切口：优先空行，其次换行；找不到就整块 */
function cutPoint(text: string): number {
  const min = Math.floor(text.length / 2);
  const para = text.lastIndexOf("\n\n");
  if (para >= min) return para + 2;
  const line = text.lastIndexOf("\n");
  if (line >= min) return line + 1;
  return text.length;
}

interface MarkdownReaderProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  jumpTarget?: CitationJumpRequest | null;
}

export function MarkdownReader({
  resource,
  projectId,
  mainDbName,
  jumpTarget,
}: MarkdownReaderProps) {
  useNotebookI18n();
  const { isDark } = useTheme();
  const markdownComponents = useChatMarkdownComponents({ isDark, idPrefix: "vl-reader" });
  const [chunks, setChunks] = useState<string[]>([]);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<{ message?: string } | null>(null);
  // 每次切换资料递增序号：新请求不因旧请求未返回被跳过，过期响应自动丢弃
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef<{ from: number; seq: number; promise: Promise<boolean> } | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const chunksRef = useRef<string[]>([]);
  const offsetRef = useRef(0);
  const highlightedElRef = useRef<HTMLElement | null>(null);
  const appliedJumpSeqRef = useRef<number>(0);

  chunksRef.current = chunks;
  offsetRef.current = offset;

  const done = total !== null && offset >= total;

  const clearHighlight = useMemoizedFn(() => {
    const prev = highlightedElRef.current;
    if (!prev) return;
    prev.removeAttribute("data-vl-cited");
    prev.style.backgroundColor = "";
    prev.style.borderLeft = "";
    prev.style.paddingLeft = "";
    prev.style.borderRadius = "";
    highlightedElRef.current = null;
  });

  const applyHighlight = useMemoizedFn((el: HTMLElement) => {
    clearHighlight();
    el.setAttribute("data-vl-cited", "true");
    el.style.backgroundColor = "color-mix(in srgb, var(--tau-accent) 14%, transparent)";
    el.style.borderLeft = "2.5px solid var(--tau-accent)";
    el.style.paddingLeft = "10px";
    el.style.borderRadius = "6px";
    highlightedElRef.current = el;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  const loadMore = useMemoizedFn((from: number, reset = false): Promise<boolean> => {
    const seq = reset ? ++requestSeqRef.current : requestSeqRef.current;
    if (!reset && from !== offsetRef.current) return Promise.resolve(false);
    if (inFlightRef.current?.from === from && inFlightRef.current.seq === seq)
      return inFlightRef.current.promise;
    const promise = (async () => {
      try {
        const result = await readVLResourceRange({
          projectId,
          mainDbName,
          resourceId: resource.id,
          startOffset: from,
          endOffset: from + CHUNK,
        });
        if (seq !== requestSeqRef.current) return false;
        if (!result.success || result.content === undefined) {
          setError({ message: result.error || undefined });
          return false;
        }
        const totalChars = result.totalChars ?? from + result.content.length;
        const cut =
          from + result.content.length >= totalChars
            ? result.content.length
            : cutPoint(result.content);
        const text = result.content.slice(0, cut);
        offsetRef.current = from + cut;
        chunksRef.current = reset ? [text] : [...chunksRef.current, text];
        setTotal(totalChars);
        setOffset(from + cut);
        setChunks(chunksRef.current);
        return true;
      } catch (error) {
        if (seq === requestSeqRef.current)
          setError({ message: error instanceof Error ? error.message : undefined });
        return false;
      } finally {
        if (inFlightRef.current?.seq === seq && inFlightRef.current.from === from)
          inFlightRef.current = null;
      }
    })();
    inFlightRef.current = { from, seq, promise };
    return promise;
  });

  useEffect(() => {
    clearHighlight();
    appliedJumpSeqRef.current = 0;
    chunksRef.current = [];
    offsetRef.current = 0;
    setChunks([]);
    setOffset(0);
    setTotal(null);
    setError(null);
    scrollEl?.scrollTo({ top: 0 });
    void loadMore(0, true);
    return () => {
      requestSeqRef.current += 1;
      inFlightRef.current = null;
      clearHighlight();
    };
    // 换资料时重读；scrollEl 只用于回到顶部
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainDbName, projectId, resource.id, resource.markdownPath, loadMore, clearHighlight]);

  // 每次提交一块后再决定续读或定位，不把尚未挂载的目标标记为已处理。
  useEffect(() => {
    if (
      !jumpTarget ||
      jumpTarget.resourceId !== resource.id ||
      jumpTarget.seq === appliedJumpSeqRef.current ||
      chunks.length === 0 ||
      error
    )
      return;
    clearHighlight();
    const source = chunks.join("");
    const targetOffset = citationSourceOffset(source, jumpTarget);
    const needMore =
      !done &&
      ((targetOffset === undefined && jumpTarget.startLine !== undefined) ||
        (targetOffset !== undefined && targetOffset >= offset));
    if (needMore) {
      void loadMore(offset);
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (!contentRef.current) return;
      const matched = findCitationBlock(contentRef.current, targetOffset, jumpTarget.previewText);
      if (matched) {
        applyHighlight(matched);
        appliedJumpSeqRef.current = jumpTarget.seq;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [
    jumpTarget,
    resource.id,
    chunks,
    offset,
    done,
    error,
    loadMore,
    applyHighlight,
    clearHighlight,
  ]);

  // 触底续读（提前 600px 预取）
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !scrollEl || done || error) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries[0]?.isIntersecting) void loadMore(offset);
      },
      { root: scrollEl, rootMargin: "0px 0px 600px 0px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [scrollEl, offset, done, error, loadMore]);

  return (
    <FadeScroll scrollRef={setScrollEl} className="min-h-0 flex-1">
      <div
        ref={contentRef}
        className="text-tau-body-lg text-ink-1 mx-auto max-w-[760px] px-10 pt-2 pb-16 leading-[1.85]"
      >
        <MarkdownProvider isDark={isDark} isVisible>
          {chunks.map((chunk, index) => (
            <div
              key={index}
              data-vl-chunk-offset={chunks
                .slice(0, index)
                .reduce((sum, text) => sum + text.length, 0)}
            >
              <MarkdownRenderer
                content={chunk}
                markdownComponents={markdownComponents}
                extraRemarkPlugins={citationPlugins}
                shouldRender
              />
            </div>
          ))}
        </MarkdownProvider>
        {error ? (
          <p className="text-tau-meta text-danger py-6 text-center">
            {t("reader.error", { error: error.message || t("reader.failed") })}
          </p>
        ) : (
          !done && (
            <div ref={sentinelRef} className="flex justify-center py-8">
              <Loader2 className="text-ink-3 size-5 animate-spin" strokeWidth={1.75} />
            </div>
          )
        )}
      </div>
    </FadeScroll>
  );
}
