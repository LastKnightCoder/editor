import { describe, expect, it } from "vitest";
import Board from "../Board";
import { createInteractionExtension } from "../extensions/builtins";
import type { BoardDeletionContinuation, BoardDeletionRequest } from "../extensions/events";

describe("选中元素的删除按键", () => {
  it("宿主延迟确认前不删除，确认只执行一次并清空选区", () => {
    const node = { id: "shape", type: "geometry", x: 10, y: 10, width: 100, height: 80 };
    const board = new Board(
      [node],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectedElements: [node], selectArea: null }
    );
    board.installExtensions([createInteractionExtension()]);
    let pending: BoardDeletionContinuation | undefined;
    board.on("element:delete-request", (request: BoardDeletionRequest) => {
      pending = request.defer();
    });
    try {
      board.onKeyDown(
        new KeyboardEvent("keydown", { key: "Delete", keyCode: 46, which: 46, cancelable: true })
      );
      expect(board.children.map(node => node.id)).toEqual(["shape"]);
      if (!pending) throw new Error("未产生删除确认");
      expect(pending.commit()).toBe(true);
      expect(board.children).toEqual([]);
      expect(board.selection.selectedElements).toEqual([]);
      expect(pending.commit()).toBe(false);
    } finally {
      board.destroy();
    }
  });

  it("取消确认后旧的删除续操作永久失效", () => {
    const node = { id: "shape", type: "geometry", x: 10, y: 10, width: 100, height: 80 };
    const board = new Board(
      [node],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectedElements: [node], selectArea: null }
    );
    board.installExtensions([createInteractionExtension()]);
    let pending: BoardDeletionContinuation | undefined;
    board.on("element:delete-request", (request: BoardDeletionRequest) => {
      pending = request.defer();
    });
    try {
      board.onKeyDown(
        new KeyboardEvent("keydown", { key: "Delete", keyCode: 46, which: 46, cancelable: true })
      );
      if (!pending) throw new Error("未产生删除确认");
      pending.cancel();
      expect(pending.commit()).toBe(false);
      expect(board.children.map(node => node.id)).toEqual(["shape"]);
    } finally {
      board.destroy();
    }
  });

  it("只读后再恢复可编辑也不会复活旧删除确认", () => {
    const node = { id: "shape", type: "geometry", x: 10, y: 10, width: 100, height: 80 };
    const board = new Board(
      [node],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectedElements: [node], selectArea: null }
    );
    board.installExtensions([createInteractionExtension()]);
    let pending: BoardDeletionContinuation | undefined;
    board.on("element:delete-request", (request: BoardDeletionRequest) => {
      pending = request.defer();
    });
    try {
      board.onKeyDown(
        new KeyboardEvent("keydown", { key: "Delete", keyCode: 46, which: 46, cancelable: true })
      );
      if (!pending) throw new Error("未产生删除确认");
      board.readonly = true;
      board.readonly = false;
      expect(pending.commit()).toBe(false);
      expect(board.children.map(node => node.id)).toEqual(["shape"]);
    } finally {
      board.destroy();
    }
  });
  it("Delete 删除选中元素并清空选区", () => {
    const node = { id: "shape", type: "geometry", x: 10, y: 10, width: 100, height: 80 };
    const board = new Board(
      [node],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectedElements: [node], selectArea: null }
    );
    board.installExtensions([createInteractionExtension()]);
    try {
      board.onKeyDown(
        new KeyboardEvent("keydown", { key: "Delete", keyCode: 46, which: 46, cancelable: true })
      );
      expect(board.children).toEqual([]);
      expect(board.selection.selectedElements).toEqual([]);
    } finally {
      board.destroy();
    }
  });

  it("移除编辑中的元素不会阻断其他元素删除", () => {
    const text = { id: "empty-text", type: "richtext", content: [] };
    const shape = { id: "shape", type: "handwrite", x: 10, y: 10, width: 100, height: 80 };
    const board = new Board(
      [text, shape],
      { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
      { selectedElements: [shape], selectArea: null }
    );
    board.installExtensions([createInteractionExtension()]);
    try {
      board.isEditingElements = [text.id];
      board.apply({ type: "remove_node", path: [0], node: text });
      board.onKeyDown(
        new KeyboardEvent("keydown", { key: "Delete", keyCode: 46, which: 46, cancelable: true })
      );
      expect(board.children).toEqual([]);
    } finally {
      board.destroy();
    }
  });
});
