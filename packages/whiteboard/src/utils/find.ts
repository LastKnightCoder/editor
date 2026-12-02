import type Board from "../Board";
import type { BoardElement, ElementBounds } from "../types";
import type { SearchTextContext } from "../types/capabilities";
import { BOARD_TO_CONTAINER } from "../constants";
import { BoardUtil } from "./BoardUtil";
import { extractRichText } from "./text";
import { ViewPortTransforms } from "../transforms/ViewPortTransforms";
import {
  EMPTY_FIND_HIGHLIGHT,
  FIND_HIGHLIGHT_EVENT,
  getBoardFindHighlight,
  setBoardFindHighlight,
  type BoardFindHighlightState,
} from "./findHighlightState";
import { IWhiteboardRichText } from "../extensions/text-service";
import { PathUtil } from "./PathUtil";
import { collectElementDomRanges, scrollRangeIfContainerScrollable } from "./findDom";
import {
  FIND_VIEW_EVENT,
  getBoardFindElement,
  getBoardFindViewChildren,
  revealBoardFindView,
} from "./findViewState";

export { FIND_HIGHLIGHT_EVENT, getBoardFindHighlight, type BoardFindHighlightState };

export interface BoardFindOptions {
  caseSensitive?: boolean;
}

export interface BoardFindMatch {
  elementId: string;
  occurrenceIndex: number;
  ancestorIds: readonly string[];
  text: string;
  start: number;
  end: number;
  textOccurrenceIndex: number;
  textOccurrences: number;
}

export interface BoardFindResults {
  count: number;
  reveal(index: number, scroll: boolean): void | (() => void);
  onClose?(index: number): void;
  getMatchKey?(index: number): string | undefined;
}

export interface BoardFindSource {
  search(query: string, options?: BoardFindOptions): BoardFindResults;
  subscribe(listener: () => void): () => void;
}

const ALL_HIGHLIGHT = "tau-global-find";
const CURRENT_HIGHLIGHT = "tau-global-find-current";
/** 低于此缩放时居中会自动抬升，既高于简化骨架阈值(0.3)又能看清文字 */
const FIND_MIN_ZOOM = 0.6;
/** 空间排序的行带高度：同一水平带内的元素优先按从左到右排列 */
const SPATIAL_ROW_BAND = 48;

function clearCssHighlights() {
  window.CSS?.highlights?.delete(ALL_HIGHLIGHT);
  window.CSS?.highlights?.delete(CURRENT_HIGHLIGHT);
}

function elementBounds(board: Board, element: BoardElement): ElementBounds {
  const bounds = board.getBounds(element);
  if (bounds) return bounds;
  if (
    typeof element.x === "number" &&
    typeof element.y === "number" &&
    typeof element.width === "number" &&
    typeof element.height === "number"
  ) {
    return {
      minX: element.x,
      minY: element.y,
      maxX: element.x + element.width,
      maxY: element.y + element.height,
    };
  }
  return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

function createSearchContext(board: Board): SearchTextContext {
  const service = board.extensions?.tryGetHostService(IWhiteboardRichText);
  return {
    extractRichText(content) {
      if (!Array.isArray(content) || content.length === 0) return "";
      return service?.extractText
        ? service.extractText(content as never)
        : extractRichText(content);
    },
    getRichTextContent(element) {
      const content = service?.getSearchContent?.(element.id) ?? element.content;
      return Array.isArray(content) ? content : undefined;
    },
  };
}

/** 收集画布内全部命中项（含折叠分栏与折叠导图子树），按画布空间阅读序排列 */
export function collectBoardSearchMatches(
  board: Board,
  query: string,
  options?: BoardFindOptions
): BoardFindMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const caseSensitive = Boolean(options?.caseSensitive);
  const pattern = new RegExp(
    trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    caseSensitive ? "gu" : "giu"
  );
  const context = createSearchContext(board);

  interface ElementHit {
    bounds: ElementBounds;
    matches: BoardFindMatch[];
  }

  const hits: ElementHit[] = [];

  const visit = (nodes: BoardElement[], ancestors: string[]) => {
    for (const element of nodes) {
      const texts = board.capabilityService
        .getElementSearchTexts(element, context)
        .flatMap(text => text.split("\n"))
        .filter(Boolean);
      const totals = new Map<string, number>();
      for (const text of texts) totals.set(text, (totals.get(text) ?? 0) + 1);
      const seen = new Map<string, number>();
      const matches: BoardFindMatch[] = [];
      for (const text of texts) {
        const textOccurrenceIndex = seen.get(text) ?? 0;
        seen.set(text, textOccurrenceIndex + 1);
        for (const result of text.matchAll(pattern)) {
          matches.push({
            elementId: element.id,
            occurrenceIndex: matches.length,
            ancestorIds: ancestors,
            text,
            start: result.index,
            end: result.index + result[0].length,
            textOccurrenceIndex,
            textOccurrences: totals.get(text) ?? 0,
          });
        }
      }
      if (matches.length) {
        hits.push({
          bounds: elementBounds(board, element),
          matches,
        });
      }

      if (Array.isArray(element.children) && element.children.length > 0) {
        visit(element.children, [...ancestors, element.id]);
      }
    }
  };

  visit(getBoardFindViewChildren(board), []);

  // 先按垂直位置聚类成行，再在同行内从左到右排列，避免固定栅格切边把相邻两张卡拆进不同行
  hits.sort((a, b) => a.bounds.minY - b.bounds.minY || a.bounds.minX - b.bounds.minX);
  const rows: ElementHit[][] = [];
  for (const hit of hits) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && hit.bounds.minY - lastRow[0].bounds.minY <= SPATIAL_ROW_BAND) {
      lastRow.push(hit);
    } else {
      rows.push([hit]);
    }
  }
  const orderedHits: ElementHit[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.bounds.minX - b.bounds.minX || a.bounds.minY - b.bounds.minY);
    orderedHits.push(...row);
  }

  return orderedHits.flatMap(hit => hit.matches);
}

function centerMatchWithReadableZoom(board: Board, element: BoardElement) {
  const container = BOARD_TO_CONTAINER.get(board);
  if (!container) return;
  const bounds = elementBounds(board, element);
  const containerWidth = container.clientWidth;
  const containerHeight = container.clientHeight;
  if (containerWidth <= 0 || containerHeight <= 0) return Promise.resolve();
  const targetZoom = Math.max(board.viewPort.zoom, FIND_MIN_ZOOM);
  const width = containerWidth / targetZoom;
  const height = containerHeight / targetZoom;
  const nextViewport = {
    zoom: targetZoom,
    width,
    height,
    minX: (bounds.minX + bounds.maxX) / 2 - width / 2,
    minY: (bounds.minY + bounds.maxY) / 2 - height / 2,
  };
  return ViewPortTransforms.animateToViewport(board, board.viewPort, nextViewport, 240);
}

function keepRangeInViewport(board: Board, container: HTMLElement, range: Range) {
  if (typeof range.getBoundingClientRect !== "function") return;
  const hit = range.getBoundingClientRect();
  const viewport = container.getBoundingClientRect();
  if (!hit.width || !hit.height || !viewport.width || !viewport.height) return;
  if (
    hit.left >= viewport.left &&
    hit.right <= viewport.right &&
    hit.top >= viewport.top &&
    hit.bottom <= viewport.bottom
  )
    return;
  ViewPortTransforms.moveViewPort(
    board,
    board.viewPort.minX +
      (hit.left + hit.width / 2 - viewport.left - viewport.width / 2) / board.viewPort.zoom,
    board.viewPort.minY +
      (hit.top + hit.height / 2 - viewport.top - viewport.height / 2) / board.viewPort.zoom
  );
}

/** 创建适配 GlobalFindBar（FindSource）的白板查找控制器 */
export function createBoardFindController(board: Board): BoardFindSource {
  let navigation: { key: string; finished: Promise<void>; scrollPending: boolean } | undefined;
  const matchKey = (match: BoardFindMatch) =>
    JSON.stringify([
      match.elementId,
      match.text,
      match.textOccurrenceIndex,
      match.start,
      match.end,
    ]);
  const paintDomHighlights = (
    matches: readonly BoardFindMatch[],
    activeMatch: BoardFindMatch,
    scroll: boolean
  ) => {
    clearCssHighlights();
    if (!window.CSS?.highlights || typeof window.Highlight !== "function") return false;
    const container = BOARD_TO_CONTAINER.get(board);
    if (!container) return false;
    const byElement = new Map<string, BoardFindMatch[]>();
    for (const match of matches) {
      const group = byElement.get(match.elementId) ?? [];
      group.push(match);
      byElement.set(match.elementId, group);
    }
    const allRanges: Range[] = [];
    let currentRange: Range | undefined;
    for (const [elementId, group] of byElement) {
      const ranges = collectElementDomRanges(container, elementId, group);
      for (const [match, range] of ranges) {
        allRanges.push(range);
        if (match === activeMatch) currentRange = range;
      }
    }
    const others = allRanges.filter(range => range !== currentRange);
    if (others.length) window.CSS.highlights.set(ALL_HIGHLIGHT, new Highlight(...others));
    if (currentRange) {
      window.CSS.highlights.set(CURRENT_HIGHLIGHT, new Highlight(currentRange));
      if (scroll) {
        scrollRangeIfContainerScrollable(currentRange);
        keepRangeInViewport(board, container, currentRange);
      }
    }
    return Boolean(currentRange);
  };
  return {
    search(query, options) {
      const matches = collectBoardSearchMatches(board, query, options);
      const matchedIds = new Set(matches.map(item => item.elementId));
      return {
        count: matches.length,
        getMatchKey: index => (matches[index] ? matchKey(matches[index]) : undefined),
        reveal(index, scroll) {
          const match = matches[index];
          if (!match) {
            clearCssHighlights();
            setBoardFindHighlight(board, EMPTY_FIND_HIGHLIGHT);
            return;
          }
          for (const ancestorId of match.ancestorIds) {
            const container = getBoardFindElement(board, ancestorId);
            if (!container) continue;
            const next = board.capabilityService.revealDescendant(container, match.elementId);
            if (!next) continue;
            if (board.readonly) {
              revealBoardFindView(board, ancestorId, match.elementId);
            } else {
              const path = PathUtil.getPathByElement(board, container);
              if (!path) continue;
              const ops = BoardUtil.diffNode(container, next, path);
              BoardUtil.normalizeOperations(ops);
              board.apply(ops, false);
            }
          }
          const target = getBoardFindElement(board, match.elementId);
          setBoardFindHighlight(board, { matchedIds, currentId: match.elementId });
          const key = matchKey(match);
          if (target && scroll) {
            navigation = {
              key,
              finished: centerMatchWithReadableZoom(board, target) ?? Promise.resolve(),
              scrollPending: true,
            };
            board.emit("element:flash", target.id);
          }
          const currentNavigation = navigation?.key === key ? navigation : undefined;
          let settled = !currentNavigation;
          let cancelled = false;
          let frame = 0;
          const paint = () => {
            frame = 0;
            if (cancelled) return;
            const shouldScroll = Boolean(settled && currentNavigation?.scrollPending);
            if (
              paintDomHighlights(matches, match, shouldScroll) &&
              shouldScroll &&
              currentNavigation
            )
              currentNavigation.scrollPending = false;
          };
          const schedule = () => {
            if (!cancelled && !frame) frame = requestAnimationFrame(paint);
          };
          const container = BOARD_TO_CONTAINER.get(board);
          const observer = container ? new MutationObserver(schedule) : undefined;
          if (container)
            observer?.observe(container, { childList: true, characterData: true, subtree: true });
          currentNavigation?.finished.then(() => {
            settled = true;
            schedule();
          });
          paint();
          schedule();
          return () => {
            cancelled = true;
            cancelAnimationFrame(frame);
            observer?.disconnect();
            clearCssHighlights();
            setBoardFindHighlight(board, EMPTY_FIND_HIGHLIGHT);
          };
        },
        onClose(index) {
          navigation = undefined;
          clearCssHighlights();
          setBoardFindHighlight(board, EMPTY_FIND_HIGHLIGHT);
          const match = matches[index];
          if (!match) return;
          const target = getBoardFindElement(board, match.elementId);
          if (!target) return;
          board.apply(
            {
              type: "set_selection",
              properties: board.selection,
              newProperties: { selectedElements: [target], selectArea: null },
            },
            false
          );
        },
      };
    },
    subscribe(listener) {
      board.on("value:change", listener);
      board.on(FIND_VIEW_EVENT, listener);
      const stop = board.extensions
        ?.tryGetHostService(IWhiteboardRichText)
        ?.subscribeSearchText?.(listener);
      return () => {
        board.off("value:change", listener);
        board.off(FIND_VIEW_EVENT, listener);
        stop?.();
      };
    },
  };
}
