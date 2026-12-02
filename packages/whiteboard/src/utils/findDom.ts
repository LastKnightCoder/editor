import type { BoardFindMatch } from "./find";

interface TextSlice {
  node: Text;
  start: number;
  end: number;
}

/** 只映射能在模型与 DOM 中明确对应的文本段，缺失段落不会借用另一处命中。 */
export function collectElementDomRanges(
  container: Element,
  elementId: string,
  matches: readonly BoardFindMatch[]
): Map<BoardFindMatch, Range> {
  const escapedId =
    typeof CSS.escape === "function" ? CSS.escape(elementId) : elementId.replace(/["\\]/g, "\\$&");
  const root = container.querySelector(`[data-whiteboard-element-id="${escapedId}"]`);
  const ranges = new Map<BoardFindMatch, Range>();
  if (!root) return ranges;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || !node.textContent) return NodeFilter.FILTER_REJECT;
      const owner = parent.closest("[data-whiteboard-element-id]");
      if (owner?.getAttribute("data-whiteboard-element-id") !== elementId)
        return NodeFilter.FILTER_REJECT;
      return parent.closest(
        'script, style, noscript, template, .katex-mathml, .sr-only, [aria-hidden="true"], [hidden], [data-slate-zero-width]'
      )
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const slices: TextSlice[] = [];
  let text = "";
  let block: Element | null = null;
  let current: Node | null;
  while ((current = walker.nextNode())) {
    const nextBlock =
      current.parentElement?.closest(
        '[data-slate-node="element"]:not([data-slate-inline="true"]), p, div, li, pre, h1, h2, h3, h4, h5, h6, td, th'
      ) ?? null;
    if (text && nextBlock !== block) text += "\n";
    block = nextBlock;
    const start = text.length;
    text += current.textContent;
    slices.push({ node: current as Text, start, end: text.length });
  }
  const positions = new Map<string, number[]>();
  for (const context of new Set(matches.map(match => match.text))) {
    const starts: number[] = [];
    let position = text.indexOf(context);
    while (position !== -1) {
      starts.push(position);
      position = text.indexOf(context, position + context.length);
    }
    positions.set(context, starts);
  }
  const contexts = [...positions];
  const independent = new Map(
    contexts.map(([context, starts]) => [
      context,
      starts.filter(
        start =>
          !contexts.some(
            ([other, candidates]) =>
              other.length > context.length &&
              candidates.some(
                offset => offset <= start && offset + other.length >= start + context.length
              )
          )
      ),
    ])
  );
  for (const match of matches) {
    const starts = independent.get(match.text) ?? [];
    // 相同段落有一部分被折叠或渲染替换时，无法判断剩下的是哪一份。
    if (starts.length !== match.textOccurrences) continue;
    const offset = starts[match.textOccurrenceIndex];
    if (offset === undefined) continue;
    const start = offset + match.start;
    const end = offset + match.end;
    const first = slices.find(slice => start >= slice.start && start < slice.end);
    const last = slices.find(slice => end > slice.start && end <= slice.end);
    if (!first || !last) continue;
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    ranges.set(match, range);
  }
  return ranges;
}

export function scrollRangeIfContainerScrollable(range: Range) {
  const target = range.startContainer.parentElement;
  let element = target;
  while (element) {
    if (element.matches("[data-whiteboard-element-id], [data-whiteboard-stage]")) return;
    if (element.scrollHeight > element.clientHeight + 2) {
      target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return;
    }
    element = element.parentElement;
  }
}
