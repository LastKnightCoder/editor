import type { TranscriptSegment } from "@/types";

export interface TranscriptExcerpt {
  text: string;
  segment: TranscriptSegment;
}

/** 只取选中的字幕文字，排除夹在句子之间的时间戳、章节和说话人按钮。 */
export function readTranscriptExcerpts(root: Element, range: Range, segments: TranscriptSegment[]) {
  const excerpts: TranscriptExcerpt[] = [];
  for (const element of root.querySelectorAll("[data-transcript-text]")) {
    if (!range.intersectsNode(element)) continue;
    const segment =
      segments[Number(element.closest("[data-segment-index]")?.getAttribute("data-segment-index"))];
    if (!segment) continue;
    const part = element.ownerDocument.createRange();
    part.selectNodeContents(element);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
      part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
      part.setEnd(range.endContainer, range.endOffset);
    const text = part.toString().trim();
    if (text) excerpts.push({ text, segment });
  }
  return excerpts;
}

export function groupTranscriptExcerpts(excerpts: TranscriptExcerpt[]) {
  const groups: TranscriptExcerpt[] = [];
  for (const excerpt of excerpts) {
    const previous = groups[groups.length - 1];
    if (previous && previous.segment.speakerId === excerpt.segment.speakerId)
      previous.text += `\n${excerpt.text}`;
    else groups.push({ ...excerpt });
  }
  return groups;
}
