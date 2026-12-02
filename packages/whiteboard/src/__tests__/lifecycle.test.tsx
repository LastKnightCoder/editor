import { extensionsWithLayer } from "./extensions.fixture";
import { Activity, StrictMode, Suspense, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import Whiteboard from "../Whiteboard";
import { defineWhiteboardExtension } from "../extensions/api";
import { useBoard } from "../hooks/useBoard";
import type Board from "../Board";
import { CANVAS_OVERLAY_ATTR, ownsBoardEvent, ownsBoardPointerEvent } from "../utils/events";
import { BOARD_TO_CONTAINER } from "../constants/map";
import { createSuspendOnce } from "./suspendOnce.fixture";
import * as Y from "yjs";
import { WhiteboardModel } from "@tau/collaboration";
import { createWhiteboardBinding } from "../collaboration/binding";
import { prepareBuiltinWhiteboardTypes } from "../collaboration/builtins";
import { FrameUtil } from "../utils/FrameUtil";
import { ColumnUtil } from "../utils/ColumnUtil";

// GSAP 模块自带全局 RAF ticker；本组只验证画布持有的交互计时器。
vi.mock("gsap", () => ({ default: { to: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});
const observer = class {
  observe() {}
  disconnect() {}
  unobserve() {}
};

function dispatchPointer(target: HTMLElement, type: string, pointerId: number, button = 2, x = 10) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: 10,
    button,
    buttons: type === "pointerdown" || type === "pointermove" ? 2 : 0,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  target.dispatchEvent(event);
}

describe("白板挂载与事件归属", () => {
  it("方向键移动中隐藏会结束计时器，隐藏后松键和恢复均不继续移动", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    // 动画帧与间隔计时共用虚拟时钟，避免 jsdom 的 RAF 间隔被真实时间卡住。
    vi.useFakeTimers({
      toFake: [
        "setInterval",
        "clearInterval",
        "Date",
        "performance",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    let board!: Board;
    function Capture() {
      board = useBoard();
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const render = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Whiteboard
          initData={[]}
          showToolbar={false}
          showAttributeSetter={false}
          showStatusBar={false}
          extensions={extensionsWithLayer(Capture)}
        />
      </Activity>
    );
    try {
      await act(async () => root.render(render("visible")));
      const canvas = container.querySelector<HTMLElement>("[data-whiteboard-root]")!;
      canvas.focus();
      act(() =>
        canvas.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }))
      );
      expect(board.interactions.activeKeyState).not.toBeNull();
      act(() => vi.advanceTimersByTime(120));
      const beforeHidden = board.viewPort.minX;
      await act(async () => root.render(render("hidden")));
      expect(board.isDestroyed).toBe(false);
      expect(board.interactions.activeKeyState).toBeNull();
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowRight" }));
        vi.advanceTimersByTime(180);
      });
      expect(board.viewPort.minX).toBe(beforeHidden);
      await act(async () => root.render(render("visible")));
      act(() => vi.advanceTimersByTime(180));
      expect(board.viewPort.minX).toBe(beforeHidden);
      // 等待动画调度器自然休眠，同时确认恢复后没有迟到的移动。
      act(() => vi.advanceTimersByTime(3000));
      expect(board.viewPort.minX).toBe(beforeHidden);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each([
    ["pointerup", false],
    ["pointercancel", false],
    ["pointerup", true],
    ["pointercancel", true],
  ] as const)("跨实例 %s（控件拦截=%s）只结束发起实例的手势", async (ending, blocked) => {
    vi.stubGlobal("ResizeObserver", observer);
    const boards: Record<string, Board> = {};
    function First() {
      boards.a = useBoard();
      return null;
    }
    function Second() {
      boards.b = useBoard();
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <Whiteboard
              initData={[]}
              showToolbar={false}
              showAttributeSetter={false}
              showStatusBar={false}
              extensions={extensionsWithLayer(First)}
            />
            <Whiteboard
              initData={[]}
              showToolbar={false}
              showAttributeSetter={false}
              showStatusBar={false}
              extensions={extensionsWithLayer(Second)}
            />
          </>
        )
      );
      const [first, second] = container.querySelectorAll<HTMLElement>("[data-whiteboard-root]");
      if (blocked) second.addEventListener(ending, event => event.stopPropagation());
      const otherEnd = vi.spyOn(
        boards.b,
        ending === "pointerup" ? "onGlobalPointerUp" : "onGlobalPointerCancel"
      );
      await act(async () => {
        dispatchPointer(first, "pointerdown", 7);
      });
      expect(boards.a.interactions.activePointerState?.name).toBe("panning");
      await act(async () => {
        dispatchPointer(second, "pointermove", 7, 2, 40);
      });
      expect(boards.a.viewPort.minX).not.toBe(0);
      expect(boards.b.viewPort.minX).toBe(0);
      await act(async () => {
        dispatchPointer(second, ending, 7, 2, 40);
      });
      expect(boards.a.interactions.activePointerState).toBeNull();
      expect(otherEnd).not.toHaveBeenCalled();
      const stopped = boards.a.viewPort.minX;
      await act(async () => {
        dispatchPointer(first, "pointermove", 7, 0, 60);
      });
      expect(boards.a.viewPort.minX).toBe(stopped);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each(["pointerup", "pointercancel"] as const)(
    "在阅读浮层内 %s 后结束画布手势，收起浮层仍可继续选择和平移",
    async ending => {
      vi.stubGlobal("ResizeObserver", observer);
      let board!: Board;
      function Capture() {
        board = useBoard();
        return null;
      }
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <Whiteboard
              initData={[]}
              showToolbar={false}
              showAttributeSetter={false}
              showStatusBar={false}
              extensions={extensionsWithLayer(Capture)}
            />
          )
        );
        const canvas = container.querySelector<HTMLElement>("[data-whiteboard-root]");
        if (!canvas) throw new Error("白板容器未挂载");
        await act(async () => dispatchPointer(canvas, "pointerdown", 7, 0));
        expect(board.interactions.activePointerState?.name).toBe("selecting");

        const overlay = document.createElement("div");
        overlay.setAttribute(CANVAS_OVERLAY_ATTR, "");
        overlay.addEventListener(ending, event => event.stopPropagation());
        canvas.append(overlay);
        await act(async () => dispatchPointer(overlay, ending, 7, 0));
        expect(board.interactions.activePointerState).toBeNull();
        const selection = board.selection;
        await act(async () => {
          dispatchPointer(overlay, "pointerdown", 8, 0);
          dispatchPointer(overlay, "pointerup", 8, 0);
        });
        expect(board.selection).toEqual(selection);
        expect(board.interactions.activePointerState).toBeNull();
        overlay.remove();

        const beforePan = board.viewPort.minX;
        await act(async () => {
          dispatchPointer(canvas, "pointerdown", 8);
          dispatchPointer(canvas, "pointermove", 8, 2, 40);
        });
        expect(board.viewPort.minX).not.toBe(beforePan);
        await act(async () => dispatchPointer(canvas, "pointerup", 8, 2, 40));
        expect(board.interactions.activePointerState).toBeNull();

        await act(async () => {
          dispatchPointer(canvas, "pointerdown", 9, 0);
          dispatchPointer(canvas, "pointerup", 9, 0);
        });
        expect(board.interactions.activePointerState).toBeNull();
      } finally {
        await act(async () => root.unmount());
      }
    }
  );

  it("不同 pointerId 的释放不会结束另一实例的手势", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    const boards: Record<string, Board> = {};
    function First() {
      boards.a = useBoard();
      return null;
    }
    function Second() {
      boards.b = useBoard();
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <Whiteboard
              initData={[]}
              showToolbar={false}
              showAttributeSetter={false}
              showStatusBar={false}
              extensions={extensionsWithLayer(First)}
            />
            <Whiteboard
              initData={[]}
              showToolbar={false}
              showAttributeSetter={false}
              showStatusBar={false}
              extensions={extensionsWithLayer(Second)}
            />
          </>
        )
      );
      const [first, second] = container.querySelectorAll<HTMLElement>("[data-whiteboard-root]");
      await act(async () => {
        dispatchPointer(first, "pointerdown", 7);
        dispatchPointer(second, "pointerdown", 8);
      });
      await act(async () => {
        dispatchPointer(first, "pointerup", 99);
      });
      expect(boards.a.interactions.activePointerState?.name).toBe("panning");
      await act(async () => {
        dispatchPointer(second, "pointerup", 8);
      });
      expect(boards.a.interactions.activePointerState?.name).toBe("panning");
      expect(boards.b.interactions.activePointerState).toBeNull();
      await act(async () => {
        dispatchPointer(second, "pointerup", 7);
      });
      expect(boards.a.interactions.activePointerState).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("隐藏期间清除实例的指针归属", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    let board!: Board;
    function Capture() {
      board = useBoard();
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const outside = document.createElement("div");
    outside.dataset.whiteboardRoot = "";
    document.body.append(outside);
    const root = createRoot(container);
    const render = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Whiteboard
          initData={[]}
          showToolbar={false}
          showAttributeSetter={false}
          showStatusBar={false}
          extensions={extensionsWithLayer(Capture)}
        />
      </Activity>
    );
    try {
      await act(async () => root.render(render("visible")));
      const canvas = container.querySelector<HTMLElement>("[data-whiteboard-root]")!;
      await act(async () => {
        dispatchPointer(canvas, "pointerdown", 7);
      });
      await act(async () => root.render(render("hidden")));
      let event!: PointerEvent;
      outside.addEventListener("pointermove", value => {
        event = value as PointerEvent;
      });
      dispatchPointer(outside, "pointermove", 7);
      expect(ownsBoardPointerEvent(board, event)).toBe(false);
      expect(board.interactions.activePointerState).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
  it("Activity 隐藏再恢复保留 Board 和历史，真正卸载才销毁", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    let board: Board | undefined;
    function Capture() {
      board = useBoard();
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const render = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Whiteboard
          initData={[]}
          showToolbar={false}
          showAttributeSetter={false}
          showStatusBar={false}
          extensions={extensionsWithLayer(Capture)}
        />
      </Activity>
    );
    await act(async () => root.render(render("visible")));
    const original = board!;
    original.undos.push([]);
    await act(async () => root.render(render("hidden")));
    expect(original.isDestroyed).toBe(false);
    await act(async () => root.render(render("visible")));
    expect(board).toBe(original);
    expect(board!.undos).toHaveLength(1);
    await act(async () => root.unmount());
    expect(original.isDestroyed).toBe(true);
  });

  it.each([false, true])(
    "文档白板停驻后恢复画框与分栏标题，解锁后仍能编辑（只读：%s）",
    async readonly => {
      vi.stubGlobal("ResizeObserver", observer);
      const doc = new Y.Doc({ gc: false });
      const model = new WhiteboardModel(doc);
      model.submit([{ type: "create_page", title: "读书计划" }], null);
      const builtins = await prepareBuiltinWhiteboardTypes();
      const binding = createWhiteboardBinding(model, {
        pageId: model.read().pages[0].id,
        types: builtins.types,
        preparedContracts: builtins.prepared,
      });
      let board: Board | undefined;
      function Capture() {
        board = useBoard();
        return null;
      }
      const extensions = extensionsWithLayer(Capture);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const render = (mode: "visible" | "hidden", locked = readonly) => (
        <Activity mode={mode}>
          <Whiteboard
            document={binding}
            initData={[]}
            initViewPort={{ minX: 0, minY: 0, width: 1200, height: 800, zoom: 1 }}
            readonly={locked}
            showToolbar={false}
            showAttributeSetter={false}
            showStatusBar={false}
            extensions={extensions}
          />
        </Activity>
      );
      const titleInput = (kind: string, id: string) => {
        const input = container.querySelector<HTMLInputElement>(`#${kind}-title-${id}`);
        if (!input) throw new Error("返回白板后标题输入框未恢复");
        return input;
      };
      try {
        await act(async () => root.render(render("visible", false)));
        if (!board) throw new Error("白板未挂载");
        const original = board;
        const frame = FrameUtil.createFrame(30, 30, 300, 160, "本周");
        const column = ColumnUtil.createColumn(420, 30, 280, "参考资料");
        await act(async () => {
          original.apply({ type: "insert_node", path: [0], node: frame });
          original.apply({ type: "insert_node", path: [1], node: column });
          root.render(render("visible"));
        });
        expect(titleInput("frame", frame.id).value).toBe("本周");
        expect(titleInput("column", column.id).value).toBe("参考资料");
        const before = model.read();
        const history = [...binding.history.undoStack];
        // 事故：Activity 恢复的标题布局 effect 先于画布重新激活，读取被误当成写入而触发元素错误边界。
        await act(async () => root.render(render("hidden")));
        await act(async () => root.render(render("visible")));
        expect(board).toBe(original);
        expect(titleInput("frame", frame.id).value).toBe("本周");
        expect(titleInput("column", column.id).value).toBe("参考资料");
        expect(model.read()).toEqual(before);
        expect(binding.history.undoStack).toEqual(history);
        await act(async () => root.render(render("visible", false)));
        const field = binding.textField(frame.id, "title");
        try {
          await act(async () =>
            field.edit({
              offset: 0,
              remove: 2,
              text: "下周",
              revision: field.getSnapshot().revision,
            })
          );
          expect(titleInput("frame", frame.id).value).toBe("下周");
          expect(model.text(frame.id, "title").toString()).toBe("下周");
          expect(titleInput("column", column.id).value).toBe("参考资料");
        } finally {
          field.dispose();
        }
      } finally {
        await act(async () => root.unmount());
        model.dispose();
        doc.destroy();
        container.remove();
      }
    }
  );

  it("首次渲染被挂起丢弃时不残留扩展实例，重试后只有提交的 Board 持有扩展", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    const boards = new Set<Board>();
    function Capture() {
      boards.add(useBoard());
      return null;
    }
    let created = 0,
      disposed = 0;
    const extensions = [
      ...extensionsWithLayer(Capture),
      defineWhiteboardExtension({
        id: "test.discard-counter",
        create: () => {
          created++;
          return { dispose: () => void disposed++ };
        },
      }),
    ];
    const { SuspendOnce, release } = createSuspendOnce();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <Suspense fallback={null}>
          <Whiteboard
            initData={[]}
            showToolbar={false}
            showAttributeSetter={false}
            showStatusBar={false}
            extensions={extensions}
          />
          <SuspendOnce />
        </Suspense>
      )
    );
    expect(created).toBe(0);
    await act(async () => release());
    expect(boards.size).toBe(1);
    const [board] = boards;
    expect(created).toBe(1);
    expect(board.isDestroyed).toBe(false);
    await act(async () => root.unmount());
    expect(board.isDestroyed).toBe(true);
    expect(disposed).toBe(1);
  });

  it("StrictMode 双挂载只创建一个 Board，模拟卸载不销毁，真正卸载才销毁", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    const boards = new Set<Board>();
    function Capture() {
      boards.add(useBoard());
      return null;
    }
    let created = 0,
      disposed = 0;
    const extensions = [
      ...extensionsWithLayer(Capture),
      defineWhiteboardExtension({
        id: "test.lifecycle-counter",
        create: () => {
          created++;
          return { dispose: () => void disposed++ };
        },
      }),
    ];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <StrictMode>
          <Whiteboard
            initData={[]}
            showToolbar={false}
            showAttributeSetter={false}
            showStatusBar={false}
            extensions={extensions}
          />
        </StrictMode>
      )
    );
    expect(boards.size).toBe(1);
    const [board] = boards;
    expect(created).toBe(1);
    expect(board.isDestroyed).toBe(false);
    expect(BOARD_TO_CONTAINER.get(board)?.isConnected).toBe(true);
    act(() =>
      board.apply(
        {
          type: "set_viewport",
          properties: board.viewPort,
          newProperties: { width: 400, height: 300 },
        },
        false
      )
    );
    expect(board.viewPort).toMatchObject({ width: 400, height: 300 });
    await act(async () => root.unmount());
    expect(board.isDestroyed).toBe(true);
    expect(disposed).toBe(1);
  });

  it("中键拖动可平移画布、穿透舞台内停止冒泡的子节点，且不触发右键菜单并阻止默认中键行为", async () => {
    vi.stubGlobal("ResizeObserver", observer);
    let board!: Board;
    function Capture() {
      board = useBoard();
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <Whiteboard
            initData={[]}
            showToolbar={false}
            showAttributeSetter={false}
            showStatusBar={false}
            extensions={extensionsWithLayer(Capture)}
          />
        )
      );
      const stage = container.querySelector<HTMLElement>("[data-whiteboard-stage]")!;
      const blocker = document.createElement("div");
      blocker.addEventListener("pointerdown", e => e.stopPropagation());
      blocker.addEventListener("mousedown", e => e.stopPropagation());
      stage.append(blocker);
      const contextMenu = vi.fn();
      board.on("internal:context-menu", contextMenu);

      const mousedown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 1,
        buttons: 4,
      });
      await act(async () => {
        blocker.dispatchEvent(mousedown);
      });
      expect(mousedown.defaultPrevented).toBe(true);

      const auxclick = new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      });
      await act(async () => {
        blocker.dispatchEvent(auxclick);
      });
      expect(auxclick.defaultPrevented).toBe(true);

      const down = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
        button: 1,
        buttons: 4,
      });
      Object.defineProperty(down, "pointerId", { value: 9 });
      await act(async () => {
        blocker.dispatchEvent(down);
      });
      expect(board.interactions.activePointerState?.name).toBe("panning");

      const move = new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 50,
        clientY: 30,
        button: 1,
        buttons: 4,
      });
      Object.defineProperty(move, "pointerId", { value: 9 });
      await act(async () => {
        document.dispatchEvent(move);
      });
      expect(board.viewPort.minX).toBeLessThan(0);
      expect(board.viewPort.minY).toBeLessThan(0);

      const up = new MouseEvent("pointerup", {
        bubbles: true,
        clientX: 50,
        clientY: 30,
        button: 1,
        buttons: 0,
      });
      Object.defineProperty(up, "pointerId", { value: 9 });
      await act(async () => {
        document.dispatchEvent(up);
      });
      expect(board.interactions.activePointerState).toBeNull();
      expect(contextMenu).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("嵌套白板事件只属于最内层实例", () => {
    const outer = document.createElement("div"),
      inner = document.createElement("div");
    outer.dataset.whiteboardRoot = "";
    inner.dataset.whiteboardRoot = "";
    outer.append(inner);
    document.body.append(outer);
    const first = { isDestroyed: false } as Board,
      second = { isDestroyed: false } as Board;
    BOARD_TO_CONTAINER.set(first, outer);
    BOARD_TO_CONTAINER.set(second, inner);
    let event!: Event;
    inner.addEventListener("test", value => {
      event = value;
    });
    inner.dispatchEvent(new Event("test"));
    expect(ownsBoardEvent(first, event)).toBe(false);
    expect(ownsBoardEvent(second, event)).toBe(true);
    BOARD_TO_CONTAINER.delete(first);
    BOARD_TO_CONTAINER.delete(second);
  });
});
