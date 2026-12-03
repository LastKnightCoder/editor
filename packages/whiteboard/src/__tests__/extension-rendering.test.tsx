import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import Whiteboard from "../Whiteboard";
import {
  createAudioExtension,
  createImageExtension,
  createVideoExtension,
} from "../extensions/builtins";
import { useBoard } from "../hooks";
import { EHandlerPosition, type ContextMenuModalPayload } from "../types";
import type { WhiteboardAPI } from "../extensions/api";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("业务渲染仅收到受控 API，缩放回调在扩展内部绑定内核", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  let body!: {
    board: WhiteboardAPI;
    element: any;
    onResizeStart: (...args: any[]) => void;
    onResize: (...args: any[]) => void;
    onResizeEnd: (...args: any[]) => void;
  };
  const extensions = [
    createVideoExtension({
      Body: (props: any) => {
        body = props as typeof body;
        return <g data-test-video />;
      },
    }),
  ];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Whiteboard
          extensions={extensions}
          initData={[
            { id: "video", type: "video", src: "video.mp4", x: 10, y: 20, width: 100, height: 80 },
          ]}
          initViewPort={{ minX: 0, minY: 0, width: 800, height: 600, zoom: 1 }}
          showToolbar={false}
          showAttributeSetter={false}
          showStatusBar={false}
        />
      )
    );
    expect(body.board).not.toHaveProperty("snap");
    expect(body.board).not.toHaveProperty("undos");
    expect(Object.isFrozen(body.element)).toBe(true);
    const original = body.element;
    await act(async () => {
      body.onResizeStart(original, { x: 110, y: 20 });
      body.onResize(
        original,
        EHandlerPosition.Right,
        { x: 110, y: 20 },
        { x: 160, y: 20 },
        false,
        false
      );
    });
    expect(body.board.getElement("video")?.width).toBe(150);
  } finally {
    await act(async () => root.unmount());
  }
});

it("媒体内置扩展都采用 options.Tool 渲染宿主工具按钮并透传动作", async () => {
  // 曾因 createImageExtension / createAudioExtension 忽略 options.Tool 而回落到仅输入 URL 的默认按钮。
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  const received: ContextMenuModalPayload[] = [];
  function ModalSpyLayer() {
    const board = useBoard();
    useEffect(() => {
      const handle = (payload: ContextMenuModalPayload) => received.push(payload);
      board.on("tau.modal.open", handle);
      return () => board.off("tau.modal.open", handle);
    }, [board]);
    return null;
  }
  const extensions = [
    createImageExtension({
      Tool: ({ run }) => (
        <button type="button" data-test-tool="image" onClick={() => run("local")}>
          image
        </button>
      ),
      layers: [{ id: "tau.test.modal-spy", position: "outside", component: ModalSpyLayer }],
    }),
    createVideoExtension({
      Tool: ({ run }) => (
        <button type="button" data-test-tool="video" onClick={() => run("local")}>
          video
        </button>
      ),
    }),
    createAudioExtension({
      Tool: ({ run }) => (
        <button type="button" data-test-tool="audio" onClick={() => run("local")}>
          audio
        </button>
      ),
    }),
  ];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Whiteboard
          extensions={extensions}
          initData={[]}
          initViewPort={{ minX: 0, minY: 0, width: 800, height: 600, zoom: 1 }}
          showAttributeSetter={false}
          showStatusBar={false}
        />
      )
    );
    for (const kind of ["image", "video", "audio"] as const) {
      const btn = host.querySelector<HTMLButtonElement>(`[data-test-tool="${kind}"]`);
      expect(btn).not.toBeNull();
      await act(async () => btn?.click());
    }
    expect(received).toEqual([
      { type: "image", action: "local" },
      { type: "video", action: "local" },
      { type: "audio", action: "local" },
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});
