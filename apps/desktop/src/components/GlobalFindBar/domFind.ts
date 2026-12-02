import type { FindResults, FindSource } from "./findOwner";
import { showFindHighlights } from "./highlights";

interface SearchTextNode {
  node: Text;
  start: number;
  end: number;
}

const isSearchUiNode = (node: Node) =>
  node instanceof HTMLElement && Boolean(node.closest(`[data-global-find-ui="true"]`));

const collectTextNodes = (root: Node): SearchTextNode[] => {
  const result: SearchTextNode[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: node => {
      if (isSearchUiNode(node.parentNode || node)) {
        return NodeFilter.FILTER_REJECT;
      }

      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, noscript, template")) {
        return NodeFilter.FILTER_REJECT;
      }

      if (!node.textContent) {
        return NodeFilter.FILTER_REJECT;
      }

      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let offset = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const textNode = node as Text;
    const text = textNode.textContent || "";
    result.push({ node: textNode, start: offset, end: offset + text.length });
    offset += text.length;
  }

  return result;
};

const createRange = (nodes: SearchTextNode[], start: number, end: number): Range | null => {
  const startNode = nodes.find(item => start >= item.start && start < item.end);
  const endNode = nodes.find(item => end > item.start && end <= item.end);
  if (!startNode || !endNode) return null;

  const range = document.createRange();
  range.setStart(startNode.node, start - startNode.start);
  range.setEnd(endNode.node, end - endNode.start);
  return range;
};

const searchRoot = (root: Node | null, query: string, caseSensitive = false): FindResults => {
  if (!root || !query) return { count: 0, reveal: () => undefined };
  const pattern = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    caseSensitive ? "gu" : "giu"
  );
  const nodes = collectTextNodes(root);
  const rawText = nodes.map(item => item.node.textContent || "").join("");
  const matches: Range[] = [];
  for (const result of rawText.matchAll(pattern)) {
    const range = createRange(nodes, result.index, result.index + result[0].length);
    if (range) matches.push(range);
  }

  return {
    count: matches.length,
    reveal(index, scroll) {
      const current = matches[index];
      showFindHighlights(current, matches);
      if (scroll)
        current?.startContainer.parentElement?.scrollIntoView?.({
          block: "center",
          inline: "nearest",
          behavior: "smooth",
        });
    },
  };
};

export function createDomFindSource(
  getRoot: () => Node | null,
  getMountRoot = getRoot
): FindSource {
  return {
    search: (query, options) => searchRoot(getRoot(), query, options?.caseSensitive),
    subscribe(listener) {
      const root = getMountRoot();
      if (!root) return () => undefined;
      const observer = new MutationObserver(listener);
      observer.observe(root, { childList: true, characterData: true, subtree: true });
      return () => observer.disconnect();
    },
  };
}
