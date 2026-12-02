import type Board from "../Board";

export interface BoardFindHighlightState {
  matchedIds: ReadonlySet<string>;
  currentId: string | null;
}

export const FIND_HIGHLIGHT_EVENT = "internal:find-highlight";

export const EMPTY_FIND_HIGHLIGHT: BoardFindHighlightState = {
  matchedIds: new Set(),
  currentId: null,
};

const highlightStates = new WeakMap<Board, BoardFindHighlightState>();

export function getBoardFindHighlight(board: Board): BoardFindHighlightState {
  return highlightStates.get(board) ?? EMPTY_FIND_HIGHLIGHT;
}

export function setBoardFindHighlight(board: Board, next: BoardFindHighlightState) {
  const prev = highlightStates.get(board);
  if (
    prev &&
    prev.currentId === next.currentId &&
    prev.matchedIds.size === next.matchedIds.size &&
    [...prev.matchedIds].every(id => next.matchedIds.has(id))
  ) {
    return;
  }
  if (next.matchedIds.size === 0 && next.currentId === null) {
    highlightStates.delete(board);
  } else {
    highlightStates.set(board, next);
  }
  board.emit(FIND_HIGHLIGHT_EVENT);
}
