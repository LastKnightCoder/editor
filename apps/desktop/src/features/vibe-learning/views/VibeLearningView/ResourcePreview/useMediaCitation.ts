import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { VLResource } from "@/types/vibe-learning";
import { parseVLCitationTime, type VLCitationTarget } from "@/utils/vlCitation";
import { readVLResourceLines, readVLResourceRange } from "@/commands/vibe-learning";
import type { CitationJumpRequest } from "../stage/MarkdownReader";

type Segment = NonNullable<VLResource["transcriptSegments"]>[number];

export function findCitedSegmentIndex(
  segments: Segment[],
  target: VLCitationTarget
): number | null {
  const first = segments[0];
  if (!first) return null;
  const time = target.timeMs ?? parseVLCitationTime(target.previewText ?? "");
  if (time !== undefined) {
    const containing = segments.findIndex(segment => time >= segment.start && time < segment.end);
    if (containing >= 0) return containing;
    let closest = 0;
    for (let index = 1; index < segments.length; index += 1) {
      if (Math.abs(segments[index].start - time) < Math.abs(segments[closest].start - time))
        closest = index;
    }
    return closest;
  }
  const normalize = (value: string) =>
    value
      .replace(/[*`_~]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const preview = normalize(target.previewText ?? "");
  if (preview.length < 4) return null;
  const matches = segments.flatMap((segment, index) => {
    const text = normalize(segment.text);
    return text.includes(preview) || (preview.includes(text) && text.length >= 4) ? [index] : [];
  });
  return matches.length === 1 ? matches[0] : null;
}

export function useMediaCitation({
  resource,
  jumpTarget,
  setMediaRef,
  segmentRefsMap,
}: {
  resource: VLResource;
  jumpTarget?: CitationJumpRequest | null;
  setMediaRef: (element: HTMLVideoElement | HTMLAudioElement | null) => void;
  segmentRefsMap: RefObject<Map<number, HTMLDivElement>>;
}) {
  const [media, setMedia] = useState<HTMLVideoElement | HTMLAudioElement | null>(null);
  const appliedSeek = useRef<{ media: HTMLMediaElement; seq: number; source: string } | null>(null);
  const [resolved, setResolved] = useState<{ request: CitationJumpRequest; timeMs: number } | null>(
    null
  );
  const target = jumpTarget?.resourceId === resource.id ? jumpTarget : null;
  const segments = resource.transcriptSegments;
  const effectiveTarget = useMemo(
    () =>
      target && resolved?.request === target ? { ...target, timeMs: resolved.timeMs } : target,
    [target, resolved]
  );
  const citedIndex = useMemo(
    () => (effectiveTarget && segments ? findCitedSegmentIndex(segments, effectiveTarget) : null),
    [segments, effectiveTarget]
  );
  const ref = useCallback(
    (element: HTMLVideoElement | HTMLAudioElement | null) => {
      setMediaRef(element);
      setMedia(element);
    },
    [setMediaRef]
  );

  useEffect(() => {
    if (
      !target ||
      Number.isFinite(target.timeMs) ||
      citedIndex !== null ||
      !target.databaseName ||
      target.projectId === undefined
    )
      return;
    const databaseName = target.databaseName;
    const projectId = target.projectId;
    let cancelled = false;
    const locate = async () => {
      try {
        const common = { mainDbName: databaseName, projectId, resourceId: resource.id };
        let timeMs: number | undefined;
        if (target.startOffset !== undefined) {
          let endOffset = target.startOffset + 240;
          let windowSize = 4096;
          while (!cancelled) {
            const startOffset = Math.max(0, endOffset - windowSize);
            const result = await readVLResourceRange({ ...common, startOffset, endOffset });
            if (cancelled || !result.success || !result.content) return;
            const relativeOffset = target.startOffset - (result.startOffset ?? startOffset);
            const timestamps = result.content.matchAll(
              /(?:\[|（)\d{1,3}:\d{2}(?::\d{2})?(?:\]|）)/g
            );
            for (const match of timestamps) {
              if (match.index > relativeOffset) break;
              timeMs = parseVLCitationTime(match[0]);
            }
            if (timeMs !== undefined || startOffset === 0) break;
            // 重叠保留跨读取边界的时间戳，长转录段按需向前追溯。
            endOffset = startOffset + 32;
            windowSize = Math.min(windowSize * 2, 64 * 1024);
          }
        } else if (target.startLine !== undefined) {
          const result = await readVLResourceLines({
            ...common,
            startLine: target.startLine,
            endLine: target.startLine + 2,
          });
          if (cancelled || !result.success || !result.content) return;
          timeMs = parseVLCitationTime(result.content);
        }
        if (cancelled) return;
        if (timeMs !== undefined) setResolved({ request: target, timeMs });
      } catch (error) {
        if (!cancelled) console.warn("[Notebook] 读取媒体引用定位失败", error);
      }
    };
    void locate();
    return () => {
      cancelled = true;
    };
  }, [target, citedIndex, resource.id]);

  const seekTime =
    effectiveTarget?.timeMs ?? (citedIndex !== null ? segments?.[citedIndex]?.start : undefined);
  useEffect(() => {
    if (!media || seekTime === undefined || !target) return;
    const seek = () => {
      if (media.readyState < 1) return;
      const previous = appliedSeek.current;
      if (
        previous?.media === media &&
        previous.seq === target.seq &&
        previous.source === media.currentSrc
      )
        return;
      const seconds = seekTime / 1000;
      if (media.duration === 0 && seconds > 0) return;
      media.currentTime = Number.isFinite(media.duration)
        ? Math.min(seconds, media.duration)
        : seconds;
      appliedSeek.current = { media, seq: target.seq, source: media.currentSrc };
    };
    media.addEventListener("loadedmetadata", seek);
    media.addEventListener("durationchange", seek);
    seek();
    return () => {
      media.removeEventListener("loadedmetadata", seek);
      media.removeEventListener("durationchange", seek);
    };
  }, [media, target, seekTime]);

  useEffect(() => {
    if (citedIndex === null) return;
    const frame = requestAnimationFrame(() =>
      segmentRefsMap.current
        .get(citedIndex)
        ?.scrollIntoView({ behavior: "smooth", block: "center" })
    );
    return () => cancelAnimationFrame(frame);
  }, [target, citedIndex, segmentRefsMap]);
  return { citedIndex, setMediaRef: ref };
}
